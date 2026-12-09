import assert from 'node:assert/strict';
import test from 'node:test';
import { ontology } from '../ontology.mjs';
import {
  PERSONAL_LIFE_OBJECT_VIEWS,
  PERSONAL_LIFE_WORKSHOP_ID,
  PERSONAL_LIFE_WORKSHOP_VERSION,
  PERSONAL_LIFE_WORKSHOP_VIEWS,
} from './solution-package.mjs';

const sharedPropByName = new Map(ontology.sharedProperties.map(sp => [sp.apiName, sp]));
const objectTypeByName = new Map(ontology.objectTypes.map(ot => [ot.apiName, ot]));
const actionTypeByName = new Map(ontology.actionTypes.map(a => [a.apiName, a]));

function resolvePropertySchema(propDef) {
  if (!propDef) return null;
  if (propDef.sharedProperty) {
    return sharedPropByName.get(propDef.sharedProperty)?.schema ?? {};
  }
  return propDef.schema ?? {};
}

function linkNamesForObjectType(typeName) {
  const names = new Set();
  for (const link of ontology.linkTypes) {
    if (link.from.type === typeName) names.add(link.from.name);
    if (link.to.type === typeName) names.add(link.to.name);
  }
  return names;
}

test('Every view in personal-life-workshop is 100% schema-valid against PersonalLife ontology definition', () => {
  assert.equal(PERSONAL_LIFE_WORKSHOP_ID, 'personal-life-workshop');
  assert.equal(PERSONAL_LIFE_WORKSHOP_VERSION, '1.5.0');
  assert.equal(PERSONAL_LIFE_WORKSHOP_VIEWS.length, 36);

  const seenIds = new Set();
  for (const view of PERSONAL_LIFE_WORKSHOP_VIEWS) {
    assert.ok(view.id && typeof view.id === 'string', 'view.id must be a non-empty string');
    assert.equal(seenIds.has(view.id), false, `duplicate view id: ${view.id}`);
    seenIds.add(view.id);

    const ot = objectTypeByName.get(view.objectType);
    assert.ok(ot, `view ${view.id}: unknown objectType "${view.objectType}"`);

    // Validate every column exists in objectType.properties or 'id'
    for (const col of view.columns ?? []) {
      assert.ok(
        col === 'id' || Object.hasOwn(ot.properties, col),
        `view ${view.id}: unknown column "${view.objectType}.${col}"`,
      );
    }

    // Validate every where key exists in objectType.properties and matches schema type & enum
    for (const [field, expectedValue] of Object.entries(view.where ?? {})) {
      const propDef = ot.properties[field];
      assert.ok(propDef, `view ${view.id}: unknown where field "${view.objectType}.${field}"`);
      const schema = resolvePropertySchema(propDef);
      if (schema.type === 'string') {
        assert.equal(typeof expectedValue, 'string', `view ${view.id}: where.${field} must be string`);
      } else if (schema.type === 'boolean') {
        assert.equal(typeof expectedValue, 'boolean', `view ${view.id}: where.${field} must be boolean`);
      } else if (schema.type === 'integer' || schema.type === 'number') {
        assert.equal(typeof expectedValue, 'number', `view ${view.id}: where.${field} must be number`);
      }
      if (Array.isArray(schema.enum)) {
        assert.ok(
          schema.enum.includes(expectedValue),
          `view ${view.id}: where.${field}="${expectedValue}" not in enum ${JSON.stringify(schema.enum)}`,
        );
      }
    }

    // Validate action bindings
    if (view.kind === 'action_form' || view.kind === 'approval_queue') {
      assert.ok(view.action, `view ${view.id} (${view.kind}) must declare an action`);
    }
    if (view.action) {
      const actionDef = actionTypeByName.get(view.action);
      assert.ok(actionDef, `view ${view.id}: unknown action "${view.action}"`);
      const objectParams = Object.entries(actionDef.objectParameters ?? {});
      if (view.kind === 'approval_queue' || objectParams.length > 0) {
        assert.ok(
          objectParams.some(([, targetType]) => targetType === view.objectType),
          `view ${view.id}: action "${view.action}" objectParameters must accept "${view.objectType}"`,
        );
      }
    }

    // Every list and approval_queue must have a matching detail view for the same objectType
    if (view.kind === 'list' || view.kind === 'approval_queue') {
      assert.ok(
        PERSONAL_LIFE_WORKSHOP_VIEWS.some(
          other => other.kind === 'detail' && other.objectType === view.objectType,
        ),
        `view ${view.id} (${view.objectType}) must have a matching detail view`,
      );
    }
  }

  // Verify all 26 original views are preserved and all 10 Person/Relationship views are present
  const expectedLegacyIds = [
    'metric-todo-tasks',
    'metric-active-commitments',
    'metric-active-matters',
    'metric-pending-external-syncs',
    'list-todo-tasks',
    'detail-task',
    'action-complete-task',
    'action-drop-task',
    'list-active-commitments',
    'detail-commitment',
    'action-fulfill-commitment',
    'action-cancel-commitment',
    'list-confirmed-events',
    'list-proposed-events',
    'detail-event',
    'action-confirm-event',
    'action-complete-event-if-past',
    'action-cancel-event',
    'list-active-matters',
    'list-waiting-matters',
    'detail-matter',
    'action-archive-matter',
    'action-complete-matter',
    'approval-external-syncs',
    'detail-external-sync',
    'action-reject-external-sync',
  ];
  const expectedNewIds = [
    'metric-active-people',
    'metric-candidate-relationships',
    'list-people',
    'detail-person',
    'action-establish-relationship',
    'action-resolve-person-identity',
    'list-active-relationships',
    'list-candidate-relationships',
    'detail-relationship',
    'action-review-candidate-relationship',
  ];
  for (const id of [...expectedLegacyIds, ...expectedNewIds]) {
    assert.ok(seenIds.has(id), `expected view "${id}" in personal-life-workshop`);
  }

  // Verify Person & Relationship exact filters and actions
  const byId = new Map(PERSONAL_LIFE_WORKSHOP_VIEWS.map(v => [v.id, v]));
  assert.deepEqual(byId.get('metric-candidate-relationships').where, { status: 'candidate' });
  assert.deepEqual(byId.get('list-active-relationships').where, { status: 'active' });
  assert.deepEqual(byId.get('list-candidate-relationships').where, { status: 'candidate' });
  assert.equal(byId.get('action-establish-relationship').action, 'EstablishRelationship');
  assert.equal(byId.get('action-resolve-person-identity').action, 'ResolvePersonIdentity');
  assert.equal(byId.get('action-review-candidate-relationship').action, 'ReviewCandidateRelationship');
  assert.deepEqual(byId.get('action-review-candidate-relationship').where, { status: 'candidate' });
});

test('Every PERSONAL_LIFE_OBJECT_VIEWS entry (including Person & Relationship) is schema-valid against PersonalLife ontology', () => {
  assert.deepEqual(
    PERSONAL_LIFE_OBJECT_VIEWS.map(v => v.type),
    ['Commitment', 'Task', 'Event', 'Matter', 'Person', 'Relationship'],
  );

  for (const ov of PERSONAL_LIFE_OBJECT_VIEWS) {
    const ot = objectTypeByName.get(ov.type);
    assert.ok(ot, `object_view: unknown ObjectType "${ov.type}"`);

    for (const propName of ov.properties) {
      assert.ok(
        propName === 'id' || Object.hasOwn(ot.properties, propName),
        `object_view ${ov.type}: unknown property "${propName}"`,
      );
    }

    const validLinks = linkNamesForObjectType(ov.type);
    for (const linkName of ov.links) {
      assert.ok(
        validLinks.has(linkName),
        `object_view ${ov.type}: unknown link "${linkName}" (valid: ${[...validLinks].join(', ')})`,
      );
    }

    for (const actionName of ov.actions) {
      assert.ok(
        actionTypeByName.has(actionName),
        `object_view ${ov.type}: unknown action "${actionName}"`,
      );
    }
  }
});
