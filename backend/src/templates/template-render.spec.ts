import { renderTemplate, templateVariables } from './template-render.js';

describe('Template rendering', () => {
  it('substitutes plain-text values once, with valid zero and false values', () => {
    expect(
      renderTemplate('{{ name }} {{count}} {{enabled}}', {
        name: '{{unexpanded}}',
        count: 0,
        enabled: false,
      }),
    ).toEqual({
      rendered: '{{unexpanded}} 0 false',
      missingVariables: [],
      reason: null,
    });
  });

  it('reports missing own properties once and provides a reusable skip reason', () => {
    expect(renderTemplate('Hi {{toString}}, {{time}} / {{time}}', {})).toEqual({
      rendered: null,
      missingVariables: ['toString', 'time'],
      reason: {
        code: 'MISSING_TEMPLATE_VARIABLE',
        message: 'Missing variables: toString, time',
      },
    });
    expect(() => templateVariables('{{contact.name}}')).toThrow(
      'Use nonempty text',
    );
  });
});
