import { swaggerEnabled } from './swagger.js';

describe('Swagger activation', () => {
  it.each([
    ['development', 'true', true],
    ['test', 'true', true],
    ['development', 'false', false],
    ['development', undefined, false],
    ['development', 'TRUE', false],
    ['production', 'true', false],
    ['staging', 'true', false],
    [undefined, 'true', false],
  ])('allows explicit local opt-in only (%s, %s)', (mode, toggle, expected) => {
    expect(
      swaggerEnabled({ NODE_ENV: mode, ANALYTICS_SWAGGER_ENABLED: toggle }),
    ).toBe(expected);
  });
});
