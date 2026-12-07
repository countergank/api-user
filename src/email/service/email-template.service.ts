import * as fs from 'node:fs';
import * as path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PaginatedResponseDTO } from '../../common/dto/paginated-response.dto';
import { DomainError } from '../../common/errors/domain.error';
import { I18nService } from '../../common/i18n/i18n.service';
import { DEFAULT_LANGUAGE, SupportedLanguage } from '../../common/i18n/interfaces/i18n.interface';
import { CreateTemplateDto } from '../dto/create-template.dto';
import { UpdateTemplateDto } from '../dto/update-template.dto';
import { EmailTemplate } from '../entities/email-template.entity';
import { EmailTemplateRepository } from '../repository/email-template.repository';
import { CacheService } from '../../config/cache';

const TEMPLATE_CACHE_PREFIX = 'cache:email-template:';
const TEMPLATE_CACHE_TTL_MS = 900_000; // 15 minutes, aligned with the RBAC caches

interface DefaultTemplate {
  slug: string;
  name: string;
  subject: string;
  contentFile: string;
  variables: string[];
}

/**
 * Seed definitions. `subject` is the Spanish fallback only: for any other
 * language, and whenever the i18n key `email.<slug_with_underscores>_subject`
 * resolves, that translation wins (see `resolve`).
 */
const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  {
    slug: 'welcome',
    name: 'Welcome / Email Verification',
    subject: 'Bienvenido {{userName}} — Verifica tu cuenta',
    contentFile: 'welcome.html',
    variables: ['userName', 'verificationLink'],
  },
  {
    slug: 'password-reset',
    name: 'Password Reset',
    subject: 'Recuperación de contraseña',
    contentFile: 'password-reset.html',
    variables: ['userName', 'resetLink'],
  },
  {
    slug: 'email-change',
    name: 'Email Change Confirmation',
    subject: 'Confirmación de cambio de email',
    contentFile: 'email-change.html',
    variables: ['userName', 'confirmationLink'],
  },
  {
    slug: 'password-changed',
    name: 'Password Changed Notification',
    subject: 'Tu contraseña fue cambiada',
    contentFile: 'password-changed.html',
    variables: ['userName'],
  },
  {
    slug: 'email-change-code',
    name: 'Email Change Verification Code',
    subject: 'Tu código de verificación para cambiar el email',
    contentFile: 'email-change-code.html',
    variables: ['userName', 'code'],
  },
  {
    slug: 'email-change-old-notice',
    name: 'Email Change Notice (previous address)',
    subject: 'El email de tu cuenta fue cambiado',
    contentFile: 'email-change-old-notice.html',
    variables: ['userName', 'newEmail', 'revertLink'],
  },
  {
    slug: 'email-change-confirmed',
    name: 'Email Change Confirmed Notification',
    subject: 'Tu email fue cambiado a esta dirección',
    contentFile: 'email-change-confirmed.html',
    variables: ['userName'],
  },
  {
    slug: 'email-change-reverted',
    name: 'Email Change Reverted Notification',
    subject: 'El cambio de email fue revertido',
    contentFile: 'email-change-reverted.html',
    variables: ['userName'],
  },
  {
    slug: 'email-change-admin-notice',
    name: 'Email Change Started by Admin Notice',
    subject: 'Un administrador inició el cambio de email de tu cuenta',
    contentFile: 'email-change-admin-notice.html',
    variables: ['userName', 'newEmail'],
  },
  {
    slug: 'email-change-canceled',
    name: 'Email Change Canceled Notice',
    subject: 'El cambio de email pendiente fue cancelado',
    contentFile: 'email-change-canceled.html',
    variables: ['userName', 'canceledEmail'],
  },
  {
    slug: 'two-factor-email-code',
    name: 'Two-Factor Email Code',
    subject: 'Tu código de respaldo para iniciar sesión',
    contentFile: 'two-factor-email-code.html',
    variables: ['userName', 'code'],
  },
  {
    slug: 'two-factor-disabled',
    name: 'Two-Factor Disabled Notice',
    subject: 'El segundo factor de tu cuenta fue desactivado',
    contentFile: 'two-factor-disabled.html',
    variables: ['userName'],
  },
];

@Injectable()
export class EmailTemplateService {
  private readonly logger = new Logger(EmailTemplateService.name);

  constructor(
    private readonly repository: EmailTemplateRepository,
    @Inject(I18nService)
    private readonly i18nService: I18nService,
    private readonly eventEmitter: EventEmitter2,
    private readonly cacheService: CacheService,
  ) {}

  /**
   * Template mutations emit a pattern invalidation so the slug cache
   * below never serves a stale template after a write.
   */
  private invalidateTemplateCaches(operation: string): void {
    this.logger.debug(`Invalidating template cache after ${operation}`);
    this.eventEmitter.emit('cache.invalidate.templates', { pattern: 'cache:email-template:*' });
  }

  async create(dto: CreateTemplateDto): Promise<EmailTemplate> {
    const exists = await this.repository.existsBySlug(dto.slug);
    if (exists) {
      throw DomainError.fromKind('TEMPLATE_SLUG_ALREADY_EXISTS');
    }

    const created = await this.repository.create({
      name: dto.name,
      slug: dto.slug,
      subject: dto.subject,
      content: dto.content,
      variables: dto.variables || [],
      imageUrl: dto.imageUrl,
      isActive: true,
      version: 1,
    });
    this.invalidateTemplateCaches('template create');
    return created;
  }

  async findPaginated(filters: {
    active?: boolean;
    page?: number;
    limit?: number;
  }): Promise<PaginatedResponseDTO<EmailTemplate>> {
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;
    const { templates, total } = await this.repository.findPage({
      active: filters.active,
      page,
      limit,
    });

    return PaginatedResponseDTO.of(templates, total, page, limit);
  }

  async findBySlug(slug: string): Promise<EmailTemplate> {
    const template = await this.findBySlugCached(slug);
    if (!template) {
      throw DomainError.fromKind('TEMPLATE_NOT_FOUND');
    }
    return template;
  }

  async update(slug: string, dto: UpdateTemplateDto): Promise<EmailTemplate> {
    const updated = await this.repository.updateBySlug(slug, dto);
    if (!updated) {
      throw DomainError.fromKind('TEMPLATE_NOT_FOUND');
    }
    this.invalidateTemplateCaches('template update');
    return updated;
  }

  async delete(slug: string): Promise<void> {
    const deleted = await this.repository.deleteBySlug(slug);
    if (!deleted) {
      throw DomainError.fromKind('TEMPLATE_NOT_FOUND');
    }
    this.invalidateTemplateCaches('template delete');
  }

  async resolve(slug: string, lang?: string): Promise<EmailTemplate> {
    const language = lang || this.i18nService.getLanguage() || DEFAULT_LANGUAGE;

    const dbTemplate = await this.findBySlugCached(slug);
    if (dbTemplate && language === DEFAULT_LANGUAGE) {
      return dbTemplate;
    }

    // Fall back to default definition
    const defaultDef = DEFAULT_TEMPLATES.find((t) => t.slug === slug);
    if (!defaultDef) {
      throw DomainError.fromKind('TEMPLATE_NOT_FOUND');
    }

    // Load language-specific HTML template (e.g., templates/en/welcome.html)
    const content = this.loadDefaultHtml(defaultDef.contentFile, language);

    const subjectKey = `email.${slug.replace(/-/g, '_')}_subject`;
    const subject = (await this.i18nService.translate(subjectKey, language)) || defaultDef.subject;

    if (dbTemplate) {
      return { ...(dbTemplate as any), subject, content };
    }

    return {
      id: `default-${defaultDef.slug}`,
      name: defaultDef.name,
      slug: defaultDef.slug,
      subject: subject,
      content,
      variables: defaultDef.variables,
      isActive: true,
      version: 0,
    } as EmailTemplate;
  }

  async warmCache(): Promise<number> {
    const templates = await this.repository.findActive();
    const results = await Promise.allSettled(
      templates.map((template) =>
        this.cacheService.set(`${TEMPLATE_CACHE_PREFIX}${template.slug}`, template, TEMPLATE_CACHE_TTL_MS),
      ),
    );
    let warmed = 0;
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        warmed += 1;
      } else {
        this.logger.warn(`Cache set failed for ${TEMPLATE_CACHE_PREFIX}${templates[index].slug}`);
      }
    });
    return warmed;
  }

  render(template: EmailTemplate, variables: Record<string, string> = {}): { subject: string; html: string } {
    const subject = this.substituteVariables(template.subject, variables);
    const html = this.substituteVariables(template.content, variables);
    return { subject, html };
  }

  async seedDefaults(): Promise<void> {
    for (const def of DEFAULT_TEMPLATES) {
      const exists = await this.repository.existsBySlug(def.slug);
      if (!exists) {
        const content = this.loadDefaultHtml(def.contentFile);
        await this.repository.create({
          name: def.name,
          slug: def.slug,
          subject: def.subject,
          content,
          variables: def.variables,
          isActive: true,
          version: 1,
        });
      }
    }
  }

  private async findBySlugCached(slug: string): Promise<EmailTemplate | null> {
    const cacheKey = `${TEMPLATE_CACHE_PREFIX}${slug}`;
    try {
      const cached = await this.cacheService.get<EmailTemplate | null>(cacheKey);
      if (cached !== undefined) return cached;
    } catch {
      this.logger.warn(`Cache get failed for ${cacheKey}, falling back to DB`);
    }

    const template = await this.repository.findBySlug(slug);

    try {
      await this.cacheService.set(cacheKey, template, TEMPLATE_CACHE_TTL_MS);
    } catch {
      this.logger.warn(`Cache set failed for ${cacheKey}`);
    }

    return template;
  }

  private substituteVariables(text: string, variables: Record<string, string>): string {
    return text.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
      return variables[key] !== undefined ? variables[key] : _match;
    });
  }

  private loadDefaultHtml(filename: string, lang?: string): string {
    // Try language-specific path (e.g., templates/en/filename) in dist/ then src/
    if (lang) {
      for (const base of ['dist', 'src']) {
        const langPath = path.join(process.cwd(), base, 'email', 'templates', lang, filename);
        if (fs.existsSync(langPath)) {
          return fs.readFileSync(langPath, 'utf-8');
        }
      }
    }

    // Fall back to defaults directory
    const distPath = path.join(process.cwd(), 'dist', 'email', 'templates', 'defaults', filename);
    const srcPath = path.join(process.cwd(), 'src', 'email', 'templates', 'defaults', filename);

    if (fs.existsSync(distPath)) {
      return fs.readFileSync(distPath, 'utf-8');
    }
    if (fs.existsSync(srcPath)) {
      return fs.readFileSync(srcPath, 'utf-8');
    }

    throw DomainError.fromKind('TEMPLATE_FILE_NOT_FOUND');
  }
}
