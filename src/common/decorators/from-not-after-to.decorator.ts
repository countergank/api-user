import { ValidationOptions, registerDecorator } from 'class-validator';
import { FromNotAfterToValidator } from '../validators/from-not-after-to.validator';

export function FromNotAfterTo<T extends object>(
  startProperty: keyof T & string,
  validationOptions?: ValidationOptions,
) {
  return function (object: T, propertyName: string) {
    registerDecorator({
      name: 'FROM_AFTER_TO',
      target: object.constructor,
      propertyName,
      constraints: [startProperty],
      options: validationOptions,
      validator: FromNotAfterToValidator,
    });
  };
}
