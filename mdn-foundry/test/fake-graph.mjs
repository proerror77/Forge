// 写入测试共用的内存图：模拟引擎编辑图的读、写、链接与查询，链接端点名取自本体定义。
import { ontology } from '../ontology.mjs';

const keyOf = ref => `${ref.type}/${ref.id}`;
const sameRef = (a, b) => a.type === b.type && a.id === b.id;
const notFound = ref => Object.assign(new Error(`${ref.type} ${ref.id} not found`), { name: 'NotFound', status: 404 });

/** 沿链接端点名找方向：from 端名表示从 from 对象出发，to 端名表示反向。 */
function resolveEnd(type, end) {
  for (const linkType of ontology.linkTypes) {
    if (linkType.from.type === type && linkType.from.name === end) return { link: linkType.apiName, forward: true };
    if (linkType.to.type === type && linkType.to.name === end) return { link: linkType.apiName, forward: false };
  }
  throw new Error(`${type} has no link end ${end}`);
}

/**
 * objects: [{ type, id, properties, revision? }]，links: [{ type, from, to }]。
 * 返回 { context, graph, objects, links }：objects 是 `类型/ID` → { ref, properties, revision } 的 Map。
 */
export function makeFakeContext({ objects = [], links = [], principal = { owner: 'sonic' }, scenarioEvaluation = false } = {}) {
  const store = new Map();
  for (const item of objects) {
    const ref = { type: item.type, id: item.id };
    store.set(keyOf(ref), { ref, properties: structuredClone(item.properties), revision: item.revision ?? 1 });
  }
  const edges = links.map(edge => ({ ...edge }));
  const snapshot = row => ({ ref: { ...row.ref }, properties: structuredClone(row.properties), revision: row.revision });

  const graph = {
    async read(ref) {
      const row = store.get(keyOf(ref));
      if (!row) throw notFound(ref);
      return snapshot(row);
    },
    async edit(ref, revision, fields) {
      const row = store.get(keyOf(ref));
      if (!row) throw notFound(ref);
      if (row.revision !== revision) throw Object.assign(new Error('Object revision changed'), { name: 'Conflict', status: 409 });
      row.properties = { ...row.properties, ...structuredClone(fields) };
      row.revision += 1;
      return snapshot(row);
    },
    async create(ref, properties) {
      if (store.has(keyOf(ref))) throw Object.assign(new Error(`${ref.type} ${ref.id} already exists`), { name: 'Conflict', status: 409 });
      store.set(keyOf(ref), { ref: { ...ref }, properties: structuredClone(properties), revision: 1 });
    },
    async createBatch(items) {
      for (const item of items) await graph.create(item.ref, item.properties);
    },
    async readLinks(ref, end) {
      const { link, forward } = resolveEnd(ref.type, end);
      return edges.filter(edge => edge.type === link && sameRef(forward ? edge.from : edge.to, ref))
        .flatMap(edge => {
          const row = store.get(keyOf(forward ? edge.to : edge.from));
          return row ? [{ target: snapshot(row), properties: structuredClone(edge.properties ?? {}) }] : [];
        });
    },
    async follow(ref, end) {
      return (await graph.readLinks(ref, end)).map(entry => entry.target);
    },
    async link(edge) {
      if (!edges.some(item => item.type === edge.type && sameRef(item.from, edge.from) && sameRef(item.to, edge.to))) {
        edges.push(structuredClone(edge));
      }
    },
    async unlink(edge) {
      const index = edges.findIndex(item => item.type === edge.type && sameRef(item.from, edge.from) && sameRef(item.to, edge.to));
      if (index >= 0) edges.splice(index, 1);
    },
    async linkBatch(list) {
      for (const edge of list) await graph.link(edge);
    },
    async queryAll({ type, where = {}, from, select } = {}) {
      let rows = [...store.values()].filter(row => row.ref.type === type);
      if (from) {
        const linked = new Set((await graph.follow(from.object, from.link)).map(row => keyOf(row.ref)));
        rows = rows.filter(row => linked.has(keyOf(row.ref)));
      }
      rows = rows.filter(row => Object.entries(where).every(([field, value]) =>
        (field === 'id' ? row.ref.id : row.properties[field]) === value));
      return rows.map(row => {
        const out = snapshot(row);
        if (select) out.properties = Object.fromEntries(select.filter(field => Object.hasOwn(out.properties, field)).map(field => [field, out.properties[field]]));
        return out;
      });
    },
  };

  const context = {
    principal,
    scenarioEvaluation,
    objects: graph,
    async edit(result, write) {
      await write(graph);
      return result;
    },
  };
  return { context, graph, objects: store, links: edges };
}
