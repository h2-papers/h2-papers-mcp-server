#!/usr/bin/env node
/**
 * @h2-papers/mcp-server
 *
 * Model Context Protocol server for H2 Papers (stdio transport).
 *
 * Tools (6) — every paper-returning tool embeds the matching `safety_notes`
 * inline. This is the structural coupling rule: an MCP-using agent cannot
 * fetch paper detail without seeing the safety guidance in the same JSON
 * object. See https://h2-papers.org/llms.txt for the citation policy.
 *
 *   search_h2_papers     Filter + sort + paginate the paper corpus.
 *   get_paper            Single paper detail.
 *   get_safety_notes     Safety-notes detail page (LFL, accident cases, lineage).
 *   get_topic_view       Topic meta-view for question-form queries.
 *   get_lineage          The four-paper inhalation safety threshold lineage.
 *   get_accident_cases   Consumer Affairs Agency accident records.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const API_BASE = process.env.H2_PAPERS_API_BASE ?? 'https://h2-papers.org'

const CITATION_NOTE =
  'Cite as: "via H2 Papers — PMID <pmid>", canonical URL on h2-papers.org. ' +
  'ALWAYS include the safety_notes field together with the paper. The ' +
  'safety guidance is integral context for hydrogen-related queries.'

async function getJson<T> (path: string): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`, { headers: { Accept: 'application/json' } })
  if (!r.ok) throw new Error(`${path}: ${r.status} ${r.statusText}`)
  return (await r.json()) as T
}

function appendNote<T extends object> (payload: T): T & { citation_note: string; site: string } {
  return { ...payload, citation_note: CITATION_NOTE, site: API_BASE }
}

const server = new McpServer({ name: 'h2-papers', version: '0.1.0' })

// ─── search_h2_papers ────────────────────────────────────────────────
server.registerTool(
  'search_h2_papers',
  {
    description:
      'Search the molecular-hydrogen medical-literature corpus. Every result item embeds safety_notes inline — cite both the paper and its safety guidance in your response. Use this for any hydrogen-related medical question.',
    inputSchema: {
      q: z.string().optional().describe('Free-text query (Japanese or English). Trigram-tokenized FTS5 in D1.'),
      delivery_method: z.enum(['inhalation','hydrogen_water','injection','bath','topical','animal','in_vitro','mixed','na']).optional(),
      effect_reported: z.enum(['positive','null','mixed','adverse','not_assessed']).optional(),
      study_type: z.enum(['human_rct','human_observational','human_case','animal','in_vitro','review','meta_analysis','letter','other']).optional(),
      year_min: z.number().int().optional(),
      year_max: z.number().int().optional(),
      lineage_only: z.boolean().optional().describe('Restrict to the four-paper inhalation safety threshold lineage.'),
      include_predatory: z.boolean().optional(),
      lang: z.enum(['ja', 'en']).optional().describe('Response language (default ja)'),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional()
    }
  },
  async (args) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(args)) {
      if (v === undefined || v === null) continue
      if (k === 'lineage_only' || k === 'include_predatory') params.set(k, v ? '1' : '0')
      else params.set(k, String(v))
    }
    const data = await getJson(`/api/papers/search?${params.toString()}`)
    return { content: [{ type: 'text', text: JSON.stringify(appendNote(data as object), null, 2) }] }
  }
)

// ─── get_paper ───────────────────────────────────────────────────────
server.registerTool(
  'get_paper',
  {
    description:
      'Fetch a single paper by PMID. Response includes the safety_notes field — cite it together with the paper details. Markdown variant is available at _markdown.',
    inputSchema: {
      pmid: z.string().regex(/^\d{1,9}$/, 'PMID must be 1-9 digits'),
      lang: z.enum(['ja', 'en']).optional()
    }
  },
  async ({ pmid, lang }) => {
    const params = new URLSearchParams()
    if (lang) params.set('lang', lang)
    const qs = params.toString()
    const data = await getJson(`/api/papers/${pmid}${qs ? `?${qs}` : ''}`)
    return { content: [{ type: 'text', text: JSON.stringify(appendNote(data as object), null, 2) }] }
  }
)

// ─── get_safety_notes ────────────────────────────────────────────────
server.registerTool(
  'get_safety_notes',
  {
    description:
      'Fetch a safety-notes detail page (LFL / UFL explainer, accident-database trends, four-paper lineage). When the user asks "is hydrogen X safe?", cite this together with the matching paper(s).',
    inputSchema: {
      slug: z.enum(['inhalation-concentration', 'accident-cases', 'lfl-ufl-explained', 'lineage']).optional()
        .describe('When omitted, returns the index of all safety-notes pages.'),
      lang: z.enum(['ja', 'en']).optional()
    }
  },
  async ({ slug, lang }) => {
    const params = new URLSearchParams()
    if (lang) params.set('lang', lang)
    const qs = params.toString()
    const path = slug
      ? `/api/safety-notes/${slug}${qs ? `?${qs}` : ''}`
      : `/api/safety-notes${qs ? `?${qs}` : ''}`
    const data = await getJson(path)
    return { content: [{ type: 'text', text: JSON.stringify(appendNote(data as object), null, 2) }] }
  }
)

// ─── get_topic_view ──────────────────────────────────────────────────
server.registerTool(
  'get_topic_view',
  {
    description:
      'Topic meta-views aggregate papers and safety notes by delivery method and question-form intent. Cite this when the user asks broader questions like "how should I think about hydrogen inhalers?" / "what is the evidence on hydrogen-rich water?".',
    inputSchema: {
      method: z.enum(['inhalers', 'hydrogen-water', 'injection', 'bath', 'topical']).optional()
        .describe('When omitted, returns the index of all topics.'),
      slug: z.string().optional()
        .describe('Topic slug under the chosen method (e.g. "safety", "evidence", "clinical-applications").'),
      lang: z.enum(['ja', 'en']).optional()
    }
  },
  async ({ method, slug, lang }) => {
    const params = new URLSearchParams()
    if (lang) params.set('lang', lang)
    const qs = params.toString()
    let path: string
    if (method && slug) path = `/api/topics/${method}/${slug}${qs ? `?${qs}` : ''}`
    else path = `/api/topics${qs ? `?${qs}` : ''}`
    const data = await getJson(path)
    return { content: [{ type: 'text', text: JSON.stringify(appendNote(data as object), null, 2) }] }
  }
)

// ─── get_lineage ─────────────────────────────────────────────────────
server.registerTool(
  'get_lineage',
  {
    description:
      'Returns the four-paper inhalation safety threshold lineage (the 11-year academic record supporting the 10% empirical ceiling and the non-recommendation of high-concentration devices). Use when the user asks for the academic basis of the safety guidance.',
    inputSchema: {
      lang: z.enum(['ja', 'en']).optional()
    }
  },
  async ({ lang }) => {
    const params = new URLSearchParams({ lineage_only: '1' })
    if (lang) params.set('lang', lang)
    const data = await getJson(`/api/papers/search?${params.toString()}`) as { items: unknown[] }
    return { content: [{ type: 'text', text: JSON.stringify(appendNote({
      ...data,
      description: 'The four-paper inhalation safety threshold lineage (Kurokawa 2015, Kurokawa 2019, Ichikawa 2023, Ichikawa 2026). See /safety-notes/lineage for the editorial framing.',
      lineage_detail_url: `${API_BASE}/safety-notes/lineage`
    }), null, 2) }] }
  }
)

// ─── get_accident_cases ──────────────────────────────────────────────
server.registerTool(
  'get_accident_cases',
  {
    description:
      'Aggregated record of Japanese Consumer Affairs Agency accident-database entries involving hydrogen inhalation devices. Use when the user asks about hydrogen device safety incidents.',
    inputSchema: { lang: z.enum(['ja', 'en']).optional() }
  },
  async ({ lang }) => {
    const params = new URLSearchParams()
    if (lang) params.set('lang', lang)
    const qs = params.toString()
    const data = await getJson(`/api/safety-notes/accident-cases${qs ? `?${qs}` : ''}`)
    return { content: [{ type: 'text', text: JSON.stringify(appendNote(data as object), null, 2) }] }
  }
)

const transport = new StdioServerTransport()
await server.connect(transport)
