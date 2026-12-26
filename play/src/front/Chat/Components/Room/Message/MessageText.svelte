<script lang="ts">
    import type { Readable, Unsubscriber } from "svelte/store";
    import { Marked } from "marked";
    import { getContext, hasContext, onDestroy, onMount, createEventDispatcher, tick } from "svelte";
    import remend from "remend";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import { linkifyBareDomains } from "../../../LinkPreview/ChatLinks";
    import { classifyChatLink } from "../../../LinkPreview/ChatLinkKind";
    import { isPlainClick, opensHere } from "../../../LinkPreview/EmbeddableLinks";
    import { openChatLinkHere } from "../../../LinkPreview/openChatLinkHere";
    import { brickImageLink, sanitizeBrickHTML } from "../../../Bots/BrickText";
    import { universeEmojis } from "../../../../Components/EmojiPicker/customEmoji";
    import type { UniverseEmojis } from "../../../../Components/EmojiPicker/customEmoji";
    import { drawCustomEmojis } from "../../../../Components/EmojiPicker/customEmojiHtml";
    import { sanitizeHTML } from "./WA-HTML-Sanitizer";
    import { MESSAGE_SENDER_CONTEXT, type MessageSenderInfo } from "./messageSenderContext";
    export let content: Readable<ChatMessageContent>;
    export let hasDepth: false;

    const dispatch = createEventDispatcher<{
        updateMessageBody: void;
    }>();

    // A Brick's text in a direct chat: nothing in it asks an outside site for a picture on its own (reply cards, F9).
    const brick = hasContext(MESSAGE_SENDER_CONTEXT)
        ? getContext<MessageSenderInfo>(MESSAGE_SENDER_CONTEXT).brickDirect === true
        : false;

    function configured(marked: Marked): Marked {
        // Custom renderer for links
        const renderer = new marked.Renderer();
        renderer.link = (href: string, title: string, text: string) => {
            const titleAttr = title ? `title="${title}"` : "";
            // A picture inside a link is already drawn as a link: keep only its words, so links never nest
            const words = brick ? text.replace(/<\/?a\b[^>]*>/gi, "") : text;
            return `<a href="${href}" target="_blank" rel="noopener noreferrer" ${titleAttr}>${words}</a>`;
        };
        // A picture a Brick writes is a link to it, never a request for it
        if (brick) renderer.image = brickImageLink;

        // Apply the custom renderer and enable line breaks
        marked.use({
            renderer,
            breaks: true,
        });

        return marked;
    }

    // Lazy loads hljs and markedHighlight, for a message that contains ```.
    async function getHighlightingMarked(): Promise<Marked> {
        const hljsPromise = import("highlight.js");
        const markedHighlightPromise = import("marked-highlight");
        const [hljsModule, markedHighlightModule] = await Promise.all([hljsPromise, markedHighlightPromise]);

        return configured(
            new Marked(
                markedHighlightModule.markedHighlight({
                    langPrefix: "hljs language-",
                    highlight(code, lang) {
                        const language = hljsModule.default.getLanguage(lang) ? lang : "plaintext";
                        return hljsModule.default.highlight(code, { language }).value;
                    },
                })
            )
        );
    }

    let html = "";
    let bubble: HTMLDivElement | undefined;
    let mounted = false;
    // The latest body asked for: a slower code render of an earlier body must not replace it.
    let latestRender = 0;

    function bodyUpdated() {
        if (mounted) dispatch("updateMessageBody");
    }

    // A message without code is written out at once, so it has its full height the first time it is drawn: older
    // messages added above the reader land at their size in one go, and nothing grows after (see RoomTimeline).
    // Code waits for its highlighter.
    function render(body: string) {
        const renderId = ++latestRender;
        const healed = remend(body);
        if (!healed.includes("```")) {
            try {
                html = linkifyBareDomains(configured(new Marked()).parse(healed) as string);
            } catch (error) {
                console.error("Failed to parse markdown content", error);
                html = body;
            }
            bodyUpdated();
            return;
        }
        getHighlightingMarked()
            .then((marked) => marked.parse(healed))
            .then((result) => {
                if (renderId === latestRender) html = linkifyBareDomains(result);
            })
            .catch((error) => {
                console.error("Failed to parse markdown content", error);
                if (renderId === latestRender) html = body;
            })
            .finally(() => {
                // A render that was replaced by a newer one has nothing new to tell the timeline.
                if (renderId === latestRender) bodyUpdated();
            });
    }

    // The picture a ":name:" is drawn with. Nearby, the universe's emoji of that name. A Matrix message says which
    // emoji it meant: from this universe it is drawn while it still exists (removed, it reads as its name); from
    // another it is drawn from the copy on the chat's server.
    function pictureFor(message: ChatMessageContent, universe: UniverseEmojis | undefined) {
        return (name: string): string | undefined => {
            const carried = message.emoticons?.[name];
            if (carried) {
                if (carried.universeId && carried.universeId === universe?.universeId) {
                    return universe.emojis.find((emoji) => emoji.id === carried.id)?.url;
                }
                return carried.url;
            }
            if (!message.universeEmoji) return undefined;
            return universe?.emojis.find((emoji) => emoji.name === name)?.url;
        };
    }

    $: shown = drawCustomEmojis(
        sanitizeHTML(brick ? sanitizeBrickHTML(html) : html),
        pictureFor($content, $universeEmojis)
    );
    // A picture drawn once the list arrives can make the message taller
    $: if (shown.includes('class="custom-emoji"')) tick().then(bodyUpdated).catch(console.error);

    // The message reads in the direction of its own words. One with no letters (an emoji, a number) follows the game's.
    $: textDirection = /\p{L}/u.test($content.body) ? ("auto" as const) : undefined;

    const unsubscriber: Unsubscriber = content.subscribe((value) => render(value.body));

    onMount(() => {
        mounted = true;
        // Links inside the message's HTML: one listener on the bubble (Enter on a focused link is a click too).
        bubble?.addEventListener("click", openLinkHere);
        if (html !== "") dispatch("updateMessageBody");
    });

    onDestroy(() => {
        bubble?.removeEventListener("click", openLinkHere);
        unsubscriber();
    });

    /**
     * A plain click on a web page link whose page the game may show opens it in the window, as its card's Open here
     * does. Video and app links (their Open here shows an embed, not the link), other links, and other clicks keep
     * opening a new tab.
     */
    function openLinkHere(event: MouseEvent) {
        const anchor = event.target instanceof Element ? event.target.closest("a") : null;
        if (!anchor || !isPlainClick(event) || !opensHere(anchor.href)) return;
        if (classifyChatLink(anchor.href).kind !== "web") return;
        event.preventDefault();
        openChatLinkHere(anchor.href);
    }

    /* eslint-disable svelte/no-at-html-tags */
</script>

<div
    class="message-bubble m-0 {hasDepth ? 'text-xs leading-4' : 'text-sm'} text-white py-1 px-2"
    style="padding-top: 7px;"
    lang=""
    bind:this={bubble}
>
    <!-- One box around the text, so its first and last block can drop the browser's outer margins. -->
    <div class="message-body" dir={textDirection}>{@html shown}</div>
    <style>
        /* A message of several paragraphs (or one starting with a list) kept 14px above its first line. */
        .message-body > :first-child {
            margin-top: 0;
        }
        .message-body > :last-child {
            margin-bottom: 0;
        }
        /* Each paragraph reads in the direction of its own words, whatever the game's language. Code is always
           left to right. */
        .message-body[dir="auto"] :where(p, li, h1, h2, h3, h4, h5, h6, td, th) {
            unicode-bidi: plaintext;
        }
        .message-bubble pre {
            direction: ltr;
            text-align: left;
        }
        .message-bubble code {
            direction: ltr;
            unicode-bidi: isolate;
        }
        .response .message-bubble p:last-of-type {
            text-overflow: ellipsis;
            overflow: hidden;
            display: -webkit-box;
            -webkit-box-orient: vertical;
            -webkit-line-clamp: 1;
        }
        .message-bubble p:last-of-type {
            margin: 0;
        }
        /* A universe's own emoji sits in the line like any other. */
        .message-bubble img.custom-emoji {
            display: inline-block;
            width: 1.6em;
            height: 1.6em;
            margin: 0;
            object-fit: contain;
            vertical-align: -0.4em;
        }
        /* Links are white. */
        .message-bubble a,
        .message-bubble a:visited,
        .message-bubble a:hover {
            color: white;
        }
        .message-bubble a {
            text-decoration: underline;
            opacity: 0.75;
        }
        .message-bubble table {
            display: block;
            overflow-x: auto;
            white-space: nowrap;
            max-width: 100%;
        }
        /* This style element is global: every rule stays inside the bubble, so it never reaches code elsewhere.
           :where() keeps the weight of a bare pre/code, so the highlighter's colours still win on a ``` block. */
        :where(.message-bubble) pre {
            margin: 0;
        }
        /* A ``` block: its own full-width box, its type a step smaller than the sentence like the chip, since
           monospace reads larger than the text face at the same size. */
        :where(.message-bubble pre) code {
            display: block;
            width: 100%;
            font-size: 0.9em;
            background-color: rgba(255, 255, 255, 0.1);
            border-radius: 8px;
            overflow-x: auto;
            padding: 0.2em 0.5em;
        }
        /* A ` word: a small chip inside the sentence, wrapping with it on a narrow screen. */
        :where(.message-bubble :not(pre)) > code {
            background-color: rgba(255, 255, 255, 0.12);
            border-radius: 6px;
            padding: 0.1em 0.35em;
            font-size: 0.9em;
            overflow-wrap: anywhere;
            box-decoration-break: clone;
            -webkit-box-decoration-break: clone;
        }
        ::-webkit-scrollbar {
            width: 2px;
            height: 6px;
        }

        /* Track */
        /* Track */
        ::-webkit-scrollbar-track {
        }

        /* Handle */
        ::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.5);
            border-radius: 3px;
        }
    </style>
</div>

<style>
</style>
