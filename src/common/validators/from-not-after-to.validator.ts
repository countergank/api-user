import { ValidationArguments, ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';

/**
 * Cross-field rule that rejects an inverted date range.
 *
 * Bounds that are missing or not valid Dates are accepted here on purpose: the
 * per-field `@IsDate()` rule on the DTO already rejects them, so this constraint
 * never reports a second error for the same malformed bound.
 */
@ValidatorConstraint({ name: 'FROM_AFTER_TO', async: false })
export class FromNotAfterToValidator implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const [startProperty] = args.constraints as [string];
    const start = (args.object as Record<string, unknown>)[startProperty];

    if (!(value instanceof Date) || !(start instanceof Date)) return true;
    if (Number.isNaN(value.getTime()) || Number.isNaN(start.getTime())) return true;

    return start.getTime() <= value.getTime();
  }

  defaultMessage(): string {
    return 'FROM_AFTER_TO';
  }
}
