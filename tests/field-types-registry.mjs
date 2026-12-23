#!/usr/bin/env node
/** 标量字段注册表最小契约测试。 */
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const registry = await jiti.import('../src/loom/fieldTypes.ts');
const schema = await jiti.import('../src/loom/schema.ts');

const expected = ['integer', 'decimal', 'string', 'boolean', 'enum', 'file', 'color', 'vector3'];
assert.deepEqual([...registry.SCALAR_TYPE_NAMES], expected);
assert.deepEqual(schema.SCALAR_TYPES, expected);
assert.equal(registry.getFieldTypeDescriptor('vector3').valueKind, 'vector3');
assert.equal(registry.getFieldTypeDescriptor('enum').label, '选择');
assert.equal(registry.isRegisteredScalarType('integer'), true);
assert.equal(registry.isRegisteredScalarType('array'), false);
assert.equal(registry.listFieldTypeDescriptors().length, expected.length);
assert.equal(Object.isFrozen(registry.FIELD_TYPE_REGISTRY), true);
assert.equal(Object.isFrozen(registry.listFieldTypeDescriptors()), true);
for (const type of expected) {
  assert.equal(registry.getFieldTypeDescriptor(type).type, type);
  assert.equal(Object.isFrozen(registry.getFieldTypeDescriptor(type)), true);
}
assert.equal(registry.isRegisteredScalarType('toString'), false);
assert.equal(registry.isRegisteredScalarType('__proto__'), false);
assert.throws(() => registry.SCALAR_TYPE_NAMES.push('array'), TypeError);
assert.throws(() => { registry.getFieldTypeDescriptor('integer').label = 'changed'; }, TypeError);
console.log(`field-types-registry: ${expected.length} descriptors passed`);
