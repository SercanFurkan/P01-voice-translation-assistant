import { unescapeAnglesDeep } from './compact';

/** Parse model text as JSON; tolerates a Markdown code fence or text around one JSON object. */
export function parseJsonLoose(text: string): unknown {
  return unescapeAnglesDeep(parseJsonRaw(text));
}

function parseJsonRaw(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to repair
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // fall through
    }
  }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(trimmed.slice(first, last + 1));
    } catch {
      // give up
    }
  }
  return undefined;
}
