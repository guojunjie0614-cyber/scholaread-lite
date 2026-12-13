import assert from 'node:assert/strict';
import { createParser, evaluateElementProps } from '@openuidev/lang-core';
import { Renderer } from '@openuidev/react-lang';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadModule } from '../scripts/lib/load-module.mjs';

const [{ library }, examples, { toSpec }] = await Promise.all([
  loadModule('renderer/src/chat/visuals/library.tsx'),
  loadModule('tests/fixtures/visual-examples.ts'),
  loadModule('renderer/src/chat/visuals/components/chart.tsx'),
]);
const schema = library.toJSONSchema();
const parser = createParser(schema, library.root);
for (const [name, program] of Object.entries(examples)) {
  const result = parser.parse(program);
  assert.deepEqual(result.meta.errors, [], name);
  assert.ok(result.root, name);
  const html = renderToStaticMarkup(createElement(Renderer, {
    response: program, library, isStreaming: false, publishObservability: false,
  }));
  assert.ok(html.length > 200, name);
}

assert.equal(toSpec({ type: 'bar', data: [{ x: 'A', y: 1 }, { x: 'B' }], x: 'x', series: ['y'] }), null);
assert.equal(toSpec({ type: 'bar', data: [{ x: 'A', y: 'unknown' }], x: 'x', series: ['y'] }), null);
assert.equal(toSpec({ type: 'pie', data: [{ x: 'A', y: -1 }], x: 'x', series: ['y'] }), null);
assert.ok(toSpec({ type: 'bar', data: [{ x: 'A', y: 0 }], x: 'x', series: ['y'] }));

const functions = Object.fromEntries(Object.entries(schema.functions)
  .map(([name, spec]) => [name, { ...spec, fn: library.functions[name].fn }]));
const slider = parser.parse(examples.sliderExample);
function evaluateWith(value) {
  const errors = [];
  const ctx = {
    getState: name => name === '$s' ? value : slider.stateDeclarations[name],
    resolveRef: () => undefined,
    functions,
  };
  const root = evaluateElementProps(slider.root, { ctx, library, store: null, errors });
  assert.deepEqual(errors, []);
  return root.props.children;
}
for (const value of [20, 75]) {
  const children = evaluateWith(value);
  const chart = children.find(node => node.typeName === 'Chart');
  assert.equal(toSpec(chart.props).rows[1]['操作数'], 100 - value);
  assert.equal(children.find(node => node.typeName === 'Text').props.text, `剩余操作数：${100 - value}`);
}
console.log('PASS examples, reactive values, missing-data rejection');
