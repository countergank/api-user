import { ValidationOptions, registerDecorator } from 'class-validator';
import { FromNotAfterToValidator } from '../validators/from-not-after-to.validator';

export function FromNotAfterTo(startProperty: string, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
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
