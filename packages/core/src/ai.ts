import Anthropic from "@anthropic-ai/sdk";
import type { Ctx } from "./context";

/**
 * Adapters for semantic search, "问知了" answers and AI summaries (issue #16). Both are configured by environment
 * and have a local fallback, so development and tests never touch the network:
 * - embeddings: `EMBEDDINGS_PROVIDER=voyage` with `VOYAGE_API_KEY` (model `EMBEDDINGS_MODEL`, default voyage-3.5),
 *   otherwise a deterministic hashing embedder (bag of words and Chinese character bigrams);
 * - text generation: Claude through the Messages API when `ANTHROPIC_API_KEY` is set (model `LLM_MODEL`), otherwise
 *   none, and callers fall back to cited passages or an extractive summary.
 */

export const EMBEDDING_DIMENSIONS = 1024;

export interface Embedder {
  /** Stored with each vector; changing it re-embeds everything. */
  readonly model: string;
  /** One vector of `EMBEDDING_DIMENSIONS` per text; `query` for search input, `document` for indexed content. */
  embed(texts: string[], kind: "document" | "query"): Promise<number[][]>;
}

export interface Llm {
  readonly model: string;
  /** The model's text, or null when it declined or failed (callers fall back). */
  generate(input: { system: string; prompt: string }): Promise<string | null>;
}

export type Ai = { embedder: Embedder; llm: Llm | null };

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Words, and for Chinese (and other unspaced scripts) single characters and bigrams. */
export function tokens(text: string) {
  const out: string[] = [];
  const lower = text.toLowerCase().normalize("NFKC");
  for (const m of lower.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[\p{L}\p{N}]+/gu)) {
    const run = m[0];
    if (!UNSPACED.test(run)) {
      out.push(run);
      continue;
    }
    const chars = [...run];
    for (let i = 0; i < chars.length; i++) {
      out.push(chars[i]!);
      if (i + 1 < chars.length) out.push(chars[i]! + chars[i + 1]!);
    }
  }
  return out;
}

function fnv1a(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic, offline: feature hashing of `tokens`, L2-normalised. Good enough to find shared words, not meaning. */
export function localEmbedder(): Embedder {
  return {
    model: "local-hash-v1",
    async embed(texts) {
      return texts.map((text) => {
        const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
        for (const t of tokens(text)) {
          const h = fnv1a(t);
          v[h % EMBEDDING_DIMENSIONS]! += h & 0x80000000 ? -1 : 1;
        }
        const norm = Math.hypot(...v);
        return norm ? v.map((x) => x / norm) : v;
      });
    },
  };
}

/** Voyage AI embeddings (Anthropic's recommended provider), at 1,024 dimensions. */
export function voyageEmbedder(opts: { apiKey: string; model?: string }): Embedder {
  const model = opts.model ?? "voyage-3.5";
  return {
    model,
    async embed(texts, kind) {
      if (texts.length === 0) return [];
      const res = await fetch("https://api.voyageai.com/v1/embeddings", {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ input: texts, model, input_type: kind, output_dimension: EMBEDDING_DIMENSIONS }),
      });
      if (!res.ok) throw new Error(`Voyage embeddings failed: ${res.status} ${await res.text()}`);
      const body = (await res.json()) as { data: { index: number; embedding: number[] }[] };
      return body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
    },
  };
}

/** Claude through the Messages API. Refusals are retried on a fallback model server-side; anything else falls back to null. */
export function anthropicLlm(opts: { apiKey: string; model?: string }): Llm {
  const client = new Anthropic({ apiKey: opts.apiKey });
  const model = opts.model ?? "claude-opus-5-5";
  return {
    model,
    async generate({ system, prompt }) {
      try {
        const response = await client.beta.messages.create({
          model,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          // Short, grounded answers and summaries: low effort is enough and keeps members waiting less.
          output_config: { effort: "low" },
          system,
          messages: [{ role: "user", content: prompt }],
        });
        if (response.stop_reason === "refusal") return null;
        const text = response.content
          .flatMap((b) => (b.type === "text" ? [b.text] : []))
          .join("")
          .trim();
        return text || null;
      } catch (error) {
        if (error instanceof Anthropic.APIError) {
          console.error(`anthropic ${error.status ?? ""}: ${error.message}`);
          return null;
        }
        throw error;
      }
    },
  };
}

/** The adapters the environment configures. */
export function aiFromEnv(env: Record<string, string | undefined> = process.env): Ai {
  const embedder =
    env.EMBEDDINGS_PROVIDER === "voyage" && env.VOYAGE_API_KEY ? voyageEmbedder({ apiKey: env.VOYAGE_API_KEY, model: env.EMBEDDINGS_MODEL }) : localEmbedder();
  const llm = env.ANTHROPIC_API_KEY ? anthropicLlm({ apiKey: env.ANTHROPIC_API_KEY, model: env.LLM_MODEL }) : null;
  return { embedder, llm };
}

let fromEnv: Ai | null = null;

/** The request's adapters (set by the app or a test), else the environment's. */
export function aiOf(ctx: Ctx): Ai {
  return ctx.ai ?? (fromEnv ??= aiFromEnv());
}
