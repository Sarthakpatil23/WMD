/**
 * Normalizes Omega RunOutput.content (string or ContentPart[]) into plain text.
 */
export function extractRunOutputText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("\n");
  }
  return "";
}

/**
 * Extracts and parses a JSON object from an LLM response that may be wrapped
 * in Markdown code fences or surrounded by brief explanatory prose.
 * Uses linear brace scanning (zero backtracking regexes).
 */
export function parseJsonObjectFromText<T extends Record<string, unknown>>(rawText: string): T | null {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return null;
  }

  // Fast path: pure JSON
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as T;
      }
    } catch {
      // Fall through to balanced-brace extraction
    }
  }

  const firstBrace = trimmed.indexOf("{");
  if (firstBrace < 0) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = firstBrace; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? "";
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const candidate = trimmed.slice(firstBrace, i + 1);
        try {
          const parsed: unknown = JSON.parse(candidate);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as T;
          }
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}
