/**
 * AI inside a page (item 45): the tool a person's own Brick has to give one of their pages one fixed AI job. The Brick writes the page and
 * names the job; Orbit keeps the job, the page sends only the named values, and nothing runs until the owner says yes in the page's window,
 * picks what it runs on and types how many uses a day. The page holds no key and cannot change what the AI is asked.
 */
import axios from "axios";

export const PAGE_AI_TOOL = "give_page_ai_job";
export const isPageAiTool = (name: string): boolean => name === PAGE_AI_TOOL;

type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: object };
};

export function pageAiToolDefinition(): ToolDefinition {
  return {
    type: "function",
    function: {
      name: PAGE_AI_TOOL,
      description:
        "Give one of this person's own pages or mini apps one AI job, so AI runs inside the page for whoever opens it (a story maker, a name ideas page, a summary of what they type). " +
        "Use it after making the page, when they asked for a page that uses AI. One job per page: the job is fixed here, the page only sends the named values. " +
        "Give the artifact id, the job in plain words (what the AI does, and what it must never do), the values the page sends (a name and a label each, every label different), and what it gets back. " +
        "The job waits until the owner says yes in the page's window, picks what it runs on and types their daily limits: never pick or suggest those numbers yourself, and never say it works before they allowed it. " +
        "Changing the job asks them again. " +
        "The page code: when its scripts start it makes one id for its own document, `const session = crypto.randomUUID()`, once, and sends it with every message. " +
        'When it loads it asks: const asked = crypto.randomUUID(); parent.postMessage({ universe: "use-ai", request: asked, session, check: true }, "*"). ' +
        'On a tap: waiting = crypto.randomUUID(); parent.postMessage({ universe: "use-ai", request: waiting, session, inputs: { <name>: <value> } }, "*"), with exactly the names you gave here, each value at most 2000 characters (set maxlength on the fields). ' +
        'It listens: window.addEventListener("message", e => { if (e.source !== window.parent || !e.data || e.data.universe !== "ai-result" || e.data.session !== session) return; ... }) and only takes an answer whose request is its own. ' +
        'e.data.status is "ok" (show e.data.text, set as textContent, never innerHTML), "ready" (the check: the button works), "used_up" (disable the button: no more for now), ' +
        '"off" (disable the button: the AI is off), "failed" (let them try again) or "busy" (another one is still being written: keep waiting). ' +
        "While waiting, disable the button and say it is being written. The rest of the page must work without the AI. " +
        "Do not write your own line about AI, privacy or limits: Universe shows those under the page. The page has no key and never sees one.",
      parameters: {
        type: "object",
        properties: {
          artifact: {
            type: "string",
            description: "The artifact id of the page.",
          },
          job: {
            type: "string",
            description: "The one job, in plain words, up to 500 characters.",
          },
          sends: {
            type: "array",
            description: "The values the page sends, 1 to 8.",
            items: {
              type: "object",
              properties: {
                name: {
                  type: "string",
                  description:
                    "The field name the page code uses: letters, digits and _ only.",
                },
                label: {
                  type: "string",
                  description:
                    "What it is, in the owner's language, a few words.",
                },
              },
              required: ["name", "label"],
            },
          },
          returns: {
            type: "string",
            description:
              'What the page gets back, a few words ("A short story").',
          },
        },
        required: ["artifact", "job", "sends", "returns"],
      },
    },
  };
}

export interface PageAiToolContext {
  where: { adminApiUrl: string; serviceToken: string };
  botId: string;
  /** The person it belongs to (their game uuid): Orbit only takes a job for their own page. */
  userId: string;
}

/** Runs the tool. Never throws: the model is told in plain words what happened. */
export async function runPageAiTool(
  args: Record<string, unknown>,
  context: PageAiToolContext
): Promise<Record<string, unknown>> {
  const cannot = { error: "That can't be done in this chat right now." };
  if (!context.where.adminApiUrl || !context.where.serviceToken) return cannot;
  if (typeof args.artifact !== "string" || !args.artifact)
    return { error: "Give the artifact id of the page." };
  try {
    const response = await axios.post(
      `${context.where.adminApiUrl}/api/bots/${encodeURIComponent(
        context.botId
      )}/page-ai`,
      {
        requesterKey: context.userId,
        artifactId: args.artifact,
        ask: { job: args.job, sends: args.sends, returns: args.returns },
      },
      {
        headers: {
          Authorization: `Bearer ${context.where.serviceToken}`,
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
        timeout: 15_000,
        validateStatus: () => true,
      }
    );
    const data = (response.data ?? {}) as { state?: unknown; error?: unknown };
    if (response.status === 404)
      return {
        error:
          "That is not a page of theirs that you made (or Universe here has no AI for pages yet). Say so plainly.",
      };
    if (response.status === 400)
      return {
        error: `The job was not taken: ${
          typeof data.error === "string" ? data.error : "check the fields"
        }. Fix it and try once more.`,
      };
    if (response.status !== 200 || typeof data.state !== "string")
      return {
        error:
          "No clear answer came back, so the job may not be saved. Say so in one plain sentence.",
      };
    if (data.state === "on")
      return {
        result:
          "The job is saved and it is the one they already allowed: the AI in the page works.",
      };
    return {
      result:
        "Saved. The AI in the page is off until they allow it: they open the page and tap Publish (or Review above the page), choose what it runs on and type the daily limits. " +
        "Say that in one short sentence, in their language.",
    };
  } catch (error) {
    console.warn(
      "[PageAiTools] The page job could not be saved:",
      error instanceof Error ? error.message : error
    );
    return {
      error:
        "No clear answer came back, so the job may not be saved. Say so in one plain sentence.",
    };
  }
}
