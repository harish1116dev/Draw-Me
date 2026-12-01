/**
 * Graph surgery on an ONNX model, done in the browser right after download.
 *
 * BiRefNet has Concat nodes that join up to 1024 tensors and Split nodes with up to 32 outputs.
 * On WebGPU every input and output is a storage buffer, and GPUs only allow 8-16 per shader
 * (phones usually 8), so the model fails to run. Both ops are associative, so each wide node
 * is replaced by a small tree of narrow ones (at most MAX_FANOUT inputs or outputs each).
 * The result is bit-identical.
 *
 * It also rewrites Sum as a tree of binary Adds: the WebGPU backend has no fp16 Sum, so ORT
 * ran those on the CPU, copying huge tensors back and forth and running out of WASM memory.
 *
 * This is a minimal protobuf rewriter: it only parses ModelProto -> GraphProto -> NodeProto
 * (plus small INT64 tensors) and copies every other field byte-for-byte, so the weights are
 * never decoded.
 */

const MAX_FANOUT = 4;

// ONNX field numbers
const MODEL_GRAPH = 7;
const GRAPH_NODE = 1, GRAPH_INITIALIZER = 5;
const NODE_INPUT = 1, NODE_OUTPUT = 2, NODE_NAME = 3, NODE_OP_TYPE = 4, NODE_ATTRIBUTE = 5, NODE_DOMAIN = 7;
const ATTR_NAME = 1, ATTR_T = 5;
const TENSOR_DIMS = 1, TENSOR_DATA_TYPE = 2, TENSOR_INT64_DATA = 7, TENSOR_NAME = 8, TENSOR_RAW_DATA = 9;
const INT64 = 7;

interface Field {
  num: number;
  wire: number;
  /** Whole field (tag + payload), for copying unchanged. */
  start: number;
  end: number;
  /** Payload of a length-delimited field (or the varint for wire type 0). */
  dataStart: number;
  dataEnd: number;
}

function readVarint(buf: Uint8Array, pos: number): [number, number] {
  let result = 0, mul = 1, b: number;
  do {
    b = buf[pos++];
    result += (b & 0x7f) * mul;
    mul *= 128;
  } while (b & 0x80);
  return [result, pos];
}

function* fields(buf: Uint8Array, start: number, end: number): Generator<Field> {
  let pos = start;
  while (pos < end) {
    const fStart = pos;
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const num = Math.floor(tag / 8), wire = tag & 7;
    let dataStart = pos, dataEnd = pos;
    if (wire === 0) pos = dataEnd = readVarint(buf, pos)[1];
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      dataStart = p2;
      dataEnd = p2 + len;
      pos = dataEnd;
    } else throw new Error(`Unsupported protobuf wire type ${wire}`);
    yield { num, wire, start: fStart, end: pos, dataStart, dataEnd };
  }
}

function varint(n: number): number[] {
  const out: number[] = [];
  while (n > 127) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function bytesField(num: number, parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const h = [...varint(num * 8 + 2), ...varint(len)];
  const out = new Uint8Array(h.length + len);
  out.set(h);
  let o = h.length;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const stringField = (num: number, s: string) => bytesField(num, [enc.encode(s)]);
const varintField = (num: number, v: number) => new Uint8Array([...varint(num * 8), ...varint(v)]);

interface ParsedNode {
  inputs: string[];
  outputs: string[];
  name: string;
  opType: string;
  domain: string;
  /** Raw attribute fields (tag included), copied as-is. */
  attrs: Uint8Array[];
}

function parseNode(buf: Uint8Array, start: number, end: number): ParsedNode {
  const n: ParsedNode = { inputs: [], outputs: [], name: '', opType: '', domain: '', attrs: [] };
  for (const f of fields(buf, start, end)) {
    const str = () => dec.decode(buf.subarray(f.dataStart, f.dataEnd));
    if (f.num === NODE_INPUT) n.inputs.push(str());
    else if (f.num === NODE_OUTPUT) n.outputs.push(str());
    else if (f.num === NODE_NAME) n.name = str();
    else if (f.num === NODE_OP_TYPE) n.opType = str();
    else if (f.num === NODE_DOMAIN) n.domain = str();
    else if (f.num === NODE_ATTRIBUTE) n.attrs.push(buf.subarray(f.start, f.end));
  }
  return n;
}

function encodeNode(n: ParsedNode): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const i of n.inputs) parts.push(stringField(NODE_INPUT, i));
  for (const o of n.outputs) parts.push(stringField(NODE_OUTPUT, o));
  parts.push(stringField(NODE_NAME, n.name));
  parts.push(stringField(NODE_OP_TYPE, n.opType));
  parts.push(...n.attrs);
  if (n.domain) parts.push(stringField(NODE_DOMAIN, n.domain));
  return bytesField(GRAPH_NODE, parts);
}

/** Wide Concat -> tree of narrow Concats (same axis attribute). */
function splitConcat(n: ParsedNode): ParsedNode[] {
  const out: ParsedNode[] = [];
  let level = n.inputs;
  let step = 0;
  while (level.length > MAX_FANOUT) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += MAX_FANOUT) {
      const group = level.slice(i, i + MAX_FANOUT);
      if (group.length === 1) {
        next.push(group[0]);
        continue;
      }
      const name = `${n.outputs[0]}__concat_part_${step}_${i}`;
      out.push({ ...n, inputs: group, outputs: [name], name: `${n.name}__part_${step}_${i}` });
      next.push(name);
    }
    level = next;
    step++;
  }
  out.push({ ...n, inputs: level });
  return out;
}

/** Sum(a, b, c, ...) -> Add(Add(a, b), Add(c, ...)): same maths, runs on the GPU. */
function sumToAdds(n: ParsedNode): ParsedNode[] {
  const out: ParsedNode[] = [];
  let level = n.inputs;
  let step = 0;
  while (level.length > 2) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 >= level.length) {
        next.push(level[i]);
        continue;
      }
      const name = `${n.outputs[0]}__sum_part_${step}_${i}`;
      out.push({ ...n, opType: 'Add', attrs: [], inputs: [level[i], level[i + 1]], outputs: [name], name: `${n.name}__add_${step}_${i}` });
      next.push(name);
    }
    level = next;
    step++;
  }
  if (level.length === 2) out.push({ ...n, opType: 'Add', attrs: [], inputs: level });
  else out.push({ ...n, opType: 'Identity', attrs: [], inputs: level });
  return out;
}

/** Wide Split -> tree of narrow Splits (same axis attribute). Parents come before children. */
function splitSplit(n: ParsedNode, sizes: number[], newTensor: (name: string, values: number[]) => void): ParsedNode[] {
  const out: ParsedNode[] = [];
  let counter = 0;
  const build = (input: string, sz: number[], outs: string[]) => {
    const id = counter++;
    const sizesName = `${n.name}__sizes_${id}`;
    if (sz.length <= MAX_FANOUT) {
      newTensor(sizesName, sz);
      out.push({ ...n, inputs: [input, sizesName], outputs: outs, name: `${n.name}__split_${id}` });
      return;
    }
    const per = Math.ceil(sz.length / MAX_FANOUT);
    const groups: { sizes: number[]; outs: string[]; name: string }[] = [];
    for (let i = 0; i < sz.length; i += per) {
      const g = sz.slice(i, i + per), o = outs.slice(i, i + per);
      groups.push({ sizes: g, outs: o, name: g.length === 1 ? o[0] : `${n.outputs[0]}__split_part_${id}_${i}` });
    }
    newTensor(sizesName, groups.map((g) => g.sizes.reduce((a, b) => a + b, 0)));
    out.push({ ...n, inputs: [input, sizesName], outputs: groups.map((g) => g.name), name: `${n.name}__split_${id}` });
    for (const g of groups) if (g.sizes.length > 1) build(g.name, g.sizes, g.outs);
  };
  build(n.inputs[0], sizes, n.outputs);
  return out;
}

/** Read an INT64 TensorProto's name and values (null for other types). */
function readInt64Tensor(buf: Uint8Array, start: number, end: number): { name: string; values: number[] } | null {
  let name = '', type = 0;
  let values: number[] = [];
  for (const f of fields(buf, start, end)) {
    if (f.num === TENSOR_NAME) name = dec.decode(buf.subarray(f.dataStart, f.dataEnd));
    else if (f.num === TENSOR_DATA_TYPE) type = readVarint(buf, f.dataStart)[0];
    else if (f.num === TENSOR_RAW_DATA) {
      const dv = new DataView(buf.buffer, buf.byteOffset + f.dataStart, f.dataEnd - f.dataStart);
      values = [];
      for (let o = 0; o + 8 <= dv.byteLength; o += 8) values.push(Number(dv.getBigInt64(o, true)));
    } else if (f.num === TENSOR_INT64_DATA) {
      if (f.wire === 2) {
        values = [];
        for (let p = f.dataStart; p < f.dataEnd; ) {
          const [v, np] = readVarint(buf, p);
          values.push(v);
          p = np;
        }
      } else values.push(readVarint(buf, f.dataStart)[0]);
    }
  }
  return type === INT64 ? { name, values } : null;
}

function encodeInt64Initializer(name: string, values: number[]): Uint8Array {
  const raw = new Uint8Array(values.length * 8);
  const dv = new DataView(raw.buffer);
  values.forEach((v, i) => dv.setBigInt64(i * 8, BigInt(v), true));
  return bytesField(GRAPH_INITIALIZER, [
    varintField(TENSOR_DIMS, values.length),
    varintField(TENSOR_DATA_TYPE, INT64),
    stringField(TENSOR_NAME, name),
    bytesField(TENSOR_RAW_DATA, [raw]),
  ]);
}

function findGraph(model: Uint8Array): Field | null {
  let graph: Field | null = null;
  for (const f of fields(model, 0, model.length)) if (f.num === MODEL_GRAPH && f.wire === 2) graph = f;
  return graph;
}

/** INT64 constants (small initializers and Constant nodes), used to read Split sizes. */
function int64Constants(model: Uint8Array, graph: Field): Map<string, number[]> {
  const consts = new Map<string, number[]>();
  for (const f of fields(model, graph.dataStart, graph.dataEnd)) {
    if (f.wire !== 2) continue;
    if (f.num === GRAPH_INITIALIZER) {
      if (f.dataEnd - f.dataStart > 4096) continue; // weights, not split sizes
      const t = readInt64Tensor(model, f.dataStart, f.dataEnd);
      if (t) consts.set(t.name, t.values);
    } else if (f.num === GRAPH_NODE) {
      const node = parseNode(model, f.dataStart, f.dataEnd);
      if (node.opType !== 'Constant' || node.outputs.length !== 1) continue;
      for (const raw of node.attrs) {
        // raw = one NODE_ATTRIBUTE field (tag + AttributeProto)
        for (const af of fields(raw, 0, raw.length)) {
          let isValue = false;
          for (const x of fields(raw, af.dataStart, af.dataEnd)) {
            if (x.num === ATTR_NAME) isValue = dec.decode(raw.subarray(x.dataStart, x.dataEnd)) === 'value';
            else if (x.num === ATTR_T && isValue) {
              const t = readInt64Tensor(raw, x.dataStart, x.dataEnd);
              if (t) consts.set(node.outputs[0], t.values);
            }
          }
        }
      }
    }
  }
  return consts;
}

/** Returns a patched copy of the model, or the same bytes if nothing needed changing. */
export function splitWideNodes(model: Uint8Array): { bytes: Uint8Array; patched: number } {
  const graph = findGraph(model);
  if (!graph) return { bytes: model, patched: 0 };
  const consts = int64Constants(model, graph);

  const graphParts: Uint8Array[] = [];
  const newInits: Uint8Array[] = [];
  let patched = 0;
  for (const f of fields(model, graph.dataStart, graph.dataEnd)) {
    if (f.num === GRAPH_NODE && f.wire === 2) {
      const node = parseNode(model, f.dataStart, f.dataEnd);
      const std = node.domain === '' || node.domain === 'ai.onnx';
      if (std && node.opType === 'Concat' && node.inputs.length > MAX_FANOUT) {
        for (const part of splitConcat(node)) graphParts.push(encodeNode(part));
        patched++;
        continue;
      }
      if (std && node.opType === 'Sum' && node.inputs.length >= 2) {
        for (const part of sumToAdds(node)) graphParts.push(encodeNode(part));
        patched++;
        continue;
      }
      if (std && node.opType === 'Split' && node.outputs.length > MAX_FANOUT && node.inputs.length === 2) {
        const sizes = consts.get(node.inputs[1]);
        if (sizes && sizes.length === node.outputs.length) {
          const parts = splitSplit(node, sizes, (name, values) => newInits.push(encodeInt64Initializer(name, values)));
          for (const part of parts) graphParts.push(encodeNode(part));
          patched++;
          continue;
        }
      }
    }
    graphParts.push(model.subarray(f.start, f.end));
  }
  if (!patched) return { bytes: model, patched: 0 };
  graphParts.push(...newInits);

  const newGraph = bytesField(MODEL_GRAPH, graphParts);
  const modelParts: Uint8Array[] = [];
  for (const f of fields(model, 0, model.length)) {
    modelParts.push(f.start === graph.start ? newGraph : model.subarray(f.start, f.end));
  }
  const total = modelParts.reduce((a, p) => a + p.length, 0);
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const p of modelParts) {
    bytes.set(p, o);
    o += p.length;
  }
  return { bytes, patched };
}

/** For diagnostics: op types with more than `min` inputs + outputs, and their counts. */
export function wideNodes(model: Uint8Array, min = MAX_FANOUT + 1): Record<string, number[]> {
  const res: Record<string, number[]> = {};
  const graph = findGraph(model);
  if (!graph) return res;
  for (const g of fields(model, graph.dataStart, graph.dataEnd)) {
    if (g.num !== GRAPH_NODE || g.wire !== 2) continue;
    const n = parseNode(model, g.dataStart, g.dataEnd);
    const io = n.inputs.length + n.outputs.length;
    if (io > min) (res[n.opType] ??= []).push(io);
  }
  return res;
}
