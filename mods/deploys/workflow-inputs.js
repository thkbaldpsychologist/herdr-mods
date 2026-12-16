// What a GitHub Actions workflow asks for when it is started by hand: its `on: workflow_dispatch: inputs:`.
// yaml.js is a bundle of the `yaml` package (see yaml.LICENSE).
import { parse } from "./yaml.js";

const KNOWN = ["string", "choice", "boolean", "number", "environment"];
const text = (v) => (v === null || v === undefined ? "" : String(v));

// { dispatchable, inputs: [{ name, type, description, required, default, options }] }, all values as text.
export function parseWorkflowInputs(source) {
  const file = parse(source);
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("This isn't a workflow file.");
  // `on` is one name, a list of names, or a mapping. YAML 1.1 readers turn the bare word into `true`.
  const on = file.on ?? file.true;
  if (on === "workflow_dispatch" || (Array.isArray(on) && on.includes("workflow_dispatch"))) return { dispatchable: true, inputs: [] };
  if (!on || typeof on !== "object" || Array.isArray(on) || !("workflow_dispatch" in on)) return { dispatchable: false, inputs: [] };
  const inputs = Object.entries(on.workflow_dispatch?.inputs ?? {}).map(([name, spec]) => {
    const i = spec ?? {}, type = KNOWN.includes(i.type) ? i.type : "string";
    const options = type === "choice" ? (i.options ?? []).map(text) : [];
    const start = type === "boolean" ? String(i.default === true || i.default === "true") : type === "choice" ? text(i.default ?? options[0]) : text(i.default);
    return { name, type, description: text(i.description), required: i.required === true, default: start, options };
  });
  return { dispatchable: true, inputs };
}
