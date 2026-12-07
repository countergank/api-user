import * as fs from 'node:fs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { DomainError } from '../../common/errors/domain.error';
import { I18nService } from '../../common/i18n/i18n.service';
import { CreateTemplateDto } from '../dto/create-template.dto';
import { UpdateTemplateDto } from '../dto/update-template.dto';
import { EmailTemplate } from '../entities/email-template.entity';
import { EmailTemplateRepository } from '../repository/email-template.repository';
import { CacheService } from '../../config/cache';
import { EmailTemplateService } from './email-template.service';

jest.mock('node:fs');

const mockedFs = fs as jest.Mocked<typeof fs>;

/**
 * Assert that a promise rejects with a DomainError carrying the expected
 * ErrorKind. Fails when the promise resolves or when the rejected value is
 * not a DomainError with the exact kind.
 */
async function expectDomainError(promise: Promise<unknown>, kind: string): Promise<void> {
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DomainError);
  expect((thrown as DomainError).kind.kind).toBe(kind);
}

describe(EmailTemplateService.name, () => {
  let service: EmailTemplateService;

  const mockEventEmitter = {
    emit: jest.fn(),
  };

  const mockCacheService = {
    get: jest.fn(),
    set: jest.fn(),
  };

  const mockRepository = {
    findBySlug: jest.fn(),
    findActive: jest.fn(),
    existsBySlug: jest.fn(),
    create: jest.fn(),
    updateBySlug: jest.fn(),
    deleteBySlug: jest.fn(),
    findPage: jest.fn(),
  };

  const mockI18nService = {
    translate: jest.fn(),
    getLanguage: jest.fn(),
    setLanguage: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mockI18nService.getLanguage.mockReturnValue('es');
    mockI18nService.translate.mockResolvedValue('Translated subject');
    mockedFs.existsSync.mockReturnValue(false);
    mockedFs.readFileSync.mockReturnValue('<h1>Default</h1>');
    mockCacheService.get.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailTemplateService,
        { provide: EmailTemplateRepository, useValue: mockRepository },
        { provide: I18nService, useValue: mockI18nService },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: CacheService, useValue: mockCacheService },
      ],
    }).compile();

    service = module.get<EmailTemplateService>(EmailTemplateService);
  });

  describe('cache invalidation events (PERF-12)', () => {
    const expectTemplateInvalidation = () => {
      expect(mockEventEmitter.emit).toHaveBeenCalledWith('cache.invalidate.templates', {
        pattern: 'cache:email-template:*',
      });
    };

    it('should emit the template invalidation event after create', async () => {
      mockRepository.existsBySlug.mockResolvedValue(false);
      mockRepository.create.mockResolvedValue({ id: 'tpl-1', slug: 'welcome' });

      await service.create({
        name: 'Welcome',
        slug: 'welcome',
        subject: 'Hello',
        content: '<p>Hi</p>',
        variables: [],
        imageUrl: 'https://cdn.example.com/welcome.png',
      });

      expectTemplateInvalidation();
    });

    it('should emit the template invalidation event after update', async () => {
      mockRepository.updateBySlug.mockResolvedValue({ slug: 'welcome', name: 'Welcome v2' });

      await service.update('welcome', { name: 'Welcome v2' } as UpdateTemplateDto);

      expectTemplateInvalidation();
    });

    it('should emit the template invalidation event after delete', async () => {
      mockRepository.deleteBySlug.mockResolvedValue(true);

      await service.delete('welcome');

      expectTemplateInvalidation();
    });

    it('should not emit the invalidation event when the mutation misses', async () => {
      mockRepository.updateBySlug.mockResolvedValue(null);

      await expect(service.update('missing', { name: 'X' } as UpdateTemplateDto)).rejects.toThrow();

      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('should throw DomainError TEMPLATE_SLUG_ALREADY_EXISTS when slug already exists', async () => {
      mockRepository.existsBySlug.mockResolvedValue(true);

      const dto: CreateTemplateDto = {
        name: 'Welcome',
        slug: 'welcome',
        subject: 'Hello',
        content: '<p>Hi</p>',
      };

      await expectDomainError(service.create(dto), 'TEMPLATE_SLUG_ALREADY_EXISTS');
    });

    it('should create a template when slug is available', async () => {
      mockRepository.existsBySlug.mockResolvedValue(false);
      const created = { id: 'tpl-1', slug: 'welcome', name: 'Welcome' };
      mockRepository.create.mockResolvedValue(created);

      const dto: CreateTemplateDto = {
        name: 'Welcome',
        slug: 'welcome',
        subject: 'Hello',
        content: '<p>Hi</p>',
        variables: ['userName'],
        imageUrl: 'https://cdn.example.com/welcome.png',
      };

      await expect(service.create(dto)).resolves.toBe(created);
      expect(mockRepository.create).toHaveBeenCalledWith({
        name: 'Welcome',
        slug: 'welcome',
        subject: 'Hello',
        content: '<p>Hi</p>',
        variables: ['userName'],
        imageUrl: 'https://cdn.example.com/welcome.png',
        isActive: true,
        version: 1,
      });
    });

    it('should default variables to an empty array when not provided', async () => {
      mockRepository.existsBySlug.mockResolvedValue(false);
      mockRepository.create.mockResolvedValue({ id: 'tpl-2' });

      const dto: CreateTemplateDto = {
        name: 'Welcome',
        slug: 'welcome',
        subject: 'Hello',
        content: '<p>Hi</p>',
      };

      await service.create(dto);
      expect(mockRepository.create).toHaveBeenCalledWith(expect.objectContaining({ variables: [] }));
    });
  });

  describe('findPaginated', () => {
    it('wraps the repository page in the collection envelope', async () => {
      const templates = [{ id: 'a' }];
      mockRepository.findPage.mockResolvedValue({ templates, total: 7 });

      const result = await service.findPaginated({ page: 2, limit: 3 });

      expect(result.data).toBe(templates);
      expect(result.total).toBe(7);
      expect(result.page).toBe(2);
      expect(result.limit).toBe(3);
      expect(result.totalPages).toBe(3);
    });

    it('passes the active filter through to the repository', async () => {
      mockRepository.findPage.mockResolvedValue({ templates: [], total: 0 });

      await service.findPaginated({ active: true, page: 1, limit: 20 });

      expect(mockRepository.findPage).toHaveBeenCalledWith({ active: true, page: 1, limit: 20 });
    });

    it('defaults to the first page of 20 items', async () => {
      mockRepository.findPage.mockResolvedValue({ templates: [], total: 0 });

      await service.findPaginated({});

      expect(mockRepository.findPage).toHaveBeenCalledWith({ active: undefined, page: 1, limit: 20 });
    });
  });

  describe('findBySlug', () => {
    it('should throw DomainError TEMPLATE_NOT_FOUND when template does not exist', async () => {
      mockRepository.findBySlug.mockResolvedValue(null);

      await expectDomainError(service.findBySlug('missing'), 'TEMPLATE_NOT_FOUND');
    });

    it('should return the template when it exists', async () => {
      const template = { id: 'tpl-1', slug: 'welcome' };
      mockRepository.findBySlug.mockResolvedValue(template);

      await expect(service.findBySlug('welcome')).resolves.toBe(template);
      expect(mockRepository.findBySlug).toHaveBeenCalledWith('welcome');
    });
  });

  describe('template read cache (PERF-14)', () => {
    it('returns the cached template without touching the repository', async () => {
      const template = { id: 'tpl-1', slug: 'welcome' };
      mockCacheService.get.mockResolvedValue(template);

      await expect(service.findBySlug('welcome')).resolves.toBe(template);
      expect(mockRepository.findBySlug).not.toHaveBeenCalled();
    });

    it('falls back to the repository on a miss and populates the cache with the TTL', async () => {
      const template = { id: 'tpl-1', slug: 'welcome' };
      mockRepository.findBySlug.mockResolvedValue(template);

      await expect(service.findBySlug('welcome')).resolves.toBe(template);
      expect(mockCacheService.set).toHaveBeenCalledWith('cache:email-template:welcome', template, 900_000);
    });

    it('caches a miss so repeated unknown slugs skip the database', async () => {
      mockRepository.findBySlug.mockResolvedValue(null);

      await expectDomainError(service.findBySlug('missing'), 'TEMPLATE_NOT_FOUND');
      expect(mockCacheService.set).toHaveBeenCalledWith('cache:email-template:missing', null, 900_000);
    });

    it('falls back to the repository when the cache read fails', async () => {
      const template = { id: 'tpl-1', slug: 'welcome' };
      mockCacheService.get.mockRejectedValue(new Error('redis down'));
      mockRepository.findBySlug.mockResolvedValue(template);

      await expect(service.findBySlug('welcome')).resolves.toBe(template);
      expect(mockRepository.findBySlug).toHaveBeenCalledWith('welcome');
    });

    it('resolve serves the cached DB template for the default language', async () => {
      const template = { id: 'tpl-1', slug: 'welcome', subject: 's', content: 'c' };
      mockCacheService.get.mockResolvedValue(template);

      await expect(service.resolve('welcome')).resolves.toBe(template);
      expect(mockRepository.findBySlug).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('should throw DomainError TEMPLATE_NOT_FOUND when template does not exist', async () => {
      mockRepository.updateBySlug.mockResolvedValue(null);

      const dto: UpdateTemplateDto = { name: 'Renamed' };

      await expectDomainError(service.update('missing', dto), 'TEMPLATE_NOT_FOUND');
    });

    it('should return the updated template when it exists', async () => {
      const updated = { id: 'tpl-1', slug: 'welcome', name: 'Renamed', version: 2 };
      mockRepository.updateBySlug.mockResolvedValue(updated);

      const dto: UpdateTemplateDto = { name: 'Renamed' };

      await expect(service.update('welcome', dto)).resolves.toBe(updated);
      expect(mockRepository.updateBySlug).toHaveBeenCalledWith('welcome', dto);
    });
  });

  describe('delete', () => {
    it('should throw DomainError TEMPLATE_NOT_FOUND when template does not exist', async () => {
      mockRepository.deleteBySlug.mockResolvedValue(false);

      await expectDomainError(service.delete('missing'), 'TEMPLATE_NOT_FOUND');
    });

    it('should resolve when template is deleted', async () => {
      mockRepository.deleteBySlug.mockResolvedValue(true);

      await expect(service.delete('welcome')).resolves.toBeUndefined();
      expect(mockRepository.deleteBySlug).toHaveBeenCalledWith('welcome');
    });
  });

  describe('resolve', () => {
    it('should throw DomainError TEMPLATE_NOT_FOUND when no DB template and no default exists', async () => {
      mockRepository.findBySlug.mockResolvedValue(null);

      await expectDomainError(service.resolve('missing-template'), 'TEMPLATE_NOT_FOUND');
    });

    it('should return the DB template when it exists and language is the default language', async () => {
      const template = { id: 'tpl-1', slug: 'welcome', subject: 'DB subject', content: '<p>DB</p>' };
      mockRepository.findBySlug.mockResolvedValue(template);
      mockI18nService.getLanguage.mockReturnValue('es');

      await expect(service.resolve('welcome')).resolves.toBe(template);
    });

    it('should throw DomainError TEMPLATE_FILE_NOT_FOUND when the default file is missing', async () => {
      mockRepository.findBySlug.mockResolvedValue(null);

      await expectDomainError(service.resolve('welcome', 'en'), 'TEMPLATE_FILE_NOT_FOUND');
    });

    it('resolves the two-factor notice subject from i18n and keeps the seed as the fallback (#570 review R2-001)', async () => {
      mockRepository.findBySlug.mockResolvedValue(null);
      mockedFs.existsSync.mockReturnValue(true);
      mockedFs.readFileSync.mockReturnValue('<p>2fa</p>');
      mockI18nService.translate.mockResolvedValue('The second factor of your account was disabled');

      await expect(service.resolve('two-factor-disabled', 'en')).resolves.toEqual(
        expect.objectContaining({ subject: 'The second factor of your account was disabled' }),
      );

      mockI18nService.translate.mockResolvedValue('');
      await expect(service.resolve('two-factor-disabled')).resolves.toEqual(
        expect.objectContaining({ subject: 'El segundo factor de tu cuenta fue desactivado' }),
      );
    });

    it('should build a default template when no DB template but a default definition exists', async () => {
      mockRepository.findBySlug.mockResolvedValue(null);
      const html = '<h1>Welcome</h1>';
      mockedFs.existsSync.mockReturnValue(true);
      mockedFs.readFileSync.mockReturnValue(html);
      mockI18nService.translate.mockResolvedValue('Bienvenido');

      const result = await service.resolve('welcome', 'en');

      expect(result).toEqual(
        expect.objectContaining({
          id: 'default-welcome',
          name: 'Welcome / Email Verification',
          slug: 'welcome',
          subject: 'Bienvenido',
          content: html,
          isActive: true,
          version: 0,
        }),
      );
    });
  });

  describe('render', () => {
    it('should substitute variables in subject and content', () => {
      const template = {
        subject: 'Hello {{userName}}',
        content: '<p>Hi {{userName}}, link: {{verificationLink}}</p>',
      } as EmailTemplate;

      const result = service.render(template, {
        userName: 'John',
        verificationLink: 'https://example.com/verify',
      });

      expect(result).toEqual({
        subject: 'Hello John',
        html: '<p>Hi John, link: https://example.com/verify</p>',
      });
    });

    it('should leave unknown variables untouched', () => {
      const template = {
        subject: 'Hi {{userName}}',
        content: '<p>{{missing}}</p>',
      } as EmailTemplate;

      const result = service.render(template, { userName: 'Jane' });

      expect(result).toEqual({
        subject: 'Hi Jane',
        html: '<p>{{missing}}</p>',
      });
    });
  });

  describe('warmCache (PERF-14)', () => {
    it('populates the slug cache for every active template in one repository read', async () => {
      const templates = [
        { id: 'tpl-1', slug: 'welcome' },
        { id: 'tpl-2', slug: 'password-reset' },
      ];
      mockRepository.findActive.mockResolvedValue(templates);

      await expect(service.warmCache()).resolves.toBe(2);
      expect(mockRepository.findActive).toHaveBeenCalledTimes(1);
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache:email-template:welcome',
        templates[0],
        900_000,
      );
      expect(mockCacheService.set).toHaveBeenCalledWith(
        'cache:email-template:password-reset',
        templates[1],
        900_000,
      );
    });

    it('keeps warming the remaining templates when one cache write fails', async () => {
      mockRepository.findActive.mockResolvedValue([{ id: 'tpl-1', slug: 'a' }, { id: 'tpl-2', slug: 'b' }]);
      mockCacheService.set.mockRejectedValueOnce(new Error('redis down'));

      await expect(service.warmCache()).resolves.toBe(1);
      expect(mockCacheService.set).toHaveBeenCalledTimes(2);
    });

    it('counts only the cache writes that succeeded', async () => {
      mockRepository.findActive.mockResolvedValue([{ id: 'tpl-1', slug: 'a' }, { id: 'tpl-2', slug: 'b' }]);
      mockCacheService.set.mockRejectedValueOnce(new Error('redis down'));

      await expect(service.warmCache()).resolves.toBe(1);
    });
  });

  describe('seedDefaults', () => {
    it('should create missing default templates, including the four email-change ones (COU-263), the two-factor notice (#570) and the emailed 2FA code (#569)', async () => {
      mockRepository.existsBySlug.mockResolvedValue(false);
      const html = '<h1>Default</h1>';
      mockedFs.existsSync.mockReturnValue(true);
      mockedFs.readFileSync.mockReturnValue(html);

      await service.seedDefaults();

      expect(mockRepository.create).toHaveBeenCalledTimes(12);
      expect(mockRepository.create).toHaveBeenCalledWith(expect.objectContaining({ slug: 'welcome', content: html }));
      expect(mockRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'two-factor-disabled', content: html }),
      );
      expect(mockRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'two-factor-email-code', content: html }),
      );
      expect(mockRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'email-change-code', content: html }),
      );
      expect(mockRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'email-change-old-notice', content: html }),
      );
      expect(mockRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'email-change-confirmed', content: html }),
      );
      expect(mockRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'email-change-reverted', content: html }),
      );
    });

    it('should skip templates that already exist', async () => {
      mockRepository.existsBySlug.mockResolvedValue(true);

      await service.seedDefaults();

      expect(mockRepository.create).not.toHaveBeenCalled();
    });
  });
});
