# Reply cards (`universe.blocks`, version 1)

A Brick's direct-message reply can carry cards between its paragraphs. The cards ride on the ordinary Matrix text event, in an extra field next to `universe.room_link`:

```json
{
    "msgtype": "m.text",
    "body": "Two warm lamps.\n\n2 desk lamps\n\n1. Lumo Fold Lamp · Lumo Store · KWD 14.500 · ★ 4.6 · Warm light, folds flat · <https://lumo-store.example/fold>\n2. Mush Mini · Atelier Home · KWD 9.900 · ★ 4.4 · Soft glow, runs on battery · <https://atelier-home.example/mush>\n\nWant me to compare them?",
    "universe.blocks": {
        "v": 1,
        "segments": [
            { "text": "Two warm lamps.\n\n" },
            {
                "text": "2 desk lamps\n\n1. Lumo Fold Lamp · Lumo Store · KWD 14.500 · ★ 4.6 · Warm light, folds flat · <https://lumo-store.example/fold>\n2. Mush Mini · Atelier Home · KWD 9.900 · ★ 4.4 · Soft glow, runs on battery · <https://atelier-home.example/mush>",
                "card": {
                    "kind": "shortlist",
                    "title": "2 desk lamps",
                    "items": [
                        {
                            "title": "Lumo Fold Lamp",
                            "source": "Lumo Store",
                            "price": "KWD 14.500",
                            "rating": 4.6,
                            "caption": "Warm light, folds flat",
                            "link": "https://lumo-store.example/fold"
                        },
                        {
                            "title": "Mush Mini",
                            "source": "Atelier Home",
                            "price": "KWD 9.900",
                            "rating": 4.4,
                            "caption": "Soft glow, runs on battery",
                            "link": "https://atelier-home.example/mush"
                        }
                    ]
                }
            },
            { "text": "\n\nWant me to compare them?" }
        ]
    }
}
```

This example is a test (`parseReplyBlocks.spec.ts` reads it): it must stay complete and valid.

## The rules that keep it safe

-   **One body.** The `text` values of the segments, put together in order, are the `body` exactly, separators included. A card's `text` is `plainText(card)` exactly. Copy, search, pins, read-aloud, older apps, other Bricks and "Show as text" all read the body, once.
-   **Nothing is repaired.** `parseReplyBlocks(body, blocks)` returns only valid cards. An invalid card (unknown kind, unknown field, wrong type, bad colour, a link that is not `https:`, words over the limits, or a segment that is not its card's plain version) turns back into its text. If anything about the whole field is uncertain (another version, an unknown key, segments that do not make the body, too big, too deep) there are no cards and the whole body shows as text. Positions are never found by searching the text or slicing HTML.
-   **Plain text only.** Every field is one line: no control characters, no line breaks, no bidirectional overrides, no lone surrogates, no invisible characters (zero width space, soft hyphen, direction marks, word joiner, the tag block; a joiner inside a word stays for Persian and emoji), and nothing that turns into a link, a picture or a tag when the same words are shown as markdown or HTML (`[a](b)`, `![a](b)`, `[a][b]`, `<tag>`), because the card's words are also the message body. For the same reason the words around a card count: when any part of the body starts a line like a reference definition (`[label]:`, also in a list or a quote; the label may run over a line break), a card with a bracket pair in its words (`![label]`, `[label]`) turns back into its text, since the body would draw the link or picture that definition names. No web address in any word field (after NFKC, so full-width spellings count: a scheme `://`, `www.`, a punycode `xn--` label, or a host name followed by a path or port such as `tracker.com/p.png` or `tracker.com:443`; a bare shop name like `amazon.com` is words and stays): the words are what a tap later sends as the person's own message, and an address there would be loaded from outside; an address lives only in `link`. Colours are `#RRGGBB`. Links are `https:` with a host and no sign-in part. A picture is an opaque media reference (`{ source, media }`), never a web address.
-   **Links without a preview.** `plainText` writes each destination as `<https://…>`: the chat shows it as a link and draws no preview, so an app that cannot draw cards asks the site for nothing until the link is tapped. Characters that would end the link early are written as their codes, and a link ending in punctuation gets an empty `#`. `link` in the card itself is unchanged. A reply already in a chat with bare destinations is still read (never written).
-   **No words of its own.** `plainText` uses only the card's own words and neutral symbols (`·`, `★`, `✓`, `→`, `○`), so it reads the same in Arabic and English.
-   **Limits** are named constants in `limits.ts`, with their industry sources in the build brief.
-   **Who sent it** is not the parser's business: the game reads the field only from a bot's `m.text` event that has not been edited or redacted (`play/src/front/Chat/Bots/ReplyBlocks.ts`).
-   **Pictures come in a second event, never as a change to the words.** A reply goes out with its words and letter tiles (pictures are slower than words and never hold them up). If the Brick then finds pictures for shortlist items or compare columns, it sends ONE event of type `app.universe.card_pictures` (not a message: no `body`, no `msgtype`, no `universe.blocks`) with `{ "v": 1, "pictures": [{ "segment": 1, "item": 0, "picture": { "source": "page", "media": "mxc://…" } }], "m.relates_to": { "rel_type": "m.reference", "event_id": "<the reply's event>" } }`. It carries picture references only: no word of the reply is repeated anywhere, so it can show nobody anything the reply did not. `applyCardPictures` is the one rule, applied by the bot before it sends and by the game before it accepts (and the game also requires that the event is from the same sender as the reply, in the same chat, and points at that reply): each entry names a shortlist item or a compare column (index of the segment in `universe.blocks.segments`, index of the item or column) and must add exactly one picture to the reply read again with the one parser, so a picture that was there is never replaced, an item is never given two, and a reply never goes past its picture cap. A client that does not know the event type does not show it (an unknown event type is not a message), so it keeps the reply as it was: the words and the tiles, which are complete by themselves.

The bot server writes both the body and the field with `buildReplyBlocks(pieces)`, which reads its own result back with the same parser and builds nothing if any card would be dropped.

## Kinds

`shortlist`, `compare`, `steps`, `facts`, `colours`, `feature`, `rows`, `universe`. Their fields are in `types.ts`. There are no other kinds and no free-form layout.

## Mapping to A2UI (subset, one way)

[A2UI](https://a2ui.org/) 1.0 is a Google-led open format for agent-made interfaces. Our field is a small, closed subset of the same idea: a fixed catalogue of read-only parts, drawn by the app's own components. No A2UI renderer or package is used, and there is **no adapter yet** (one is written only when an outside producer needs it). Conversion is not promised to be lossless.

| Universe card | Nearest A2UI parts                                                          |
| ------------- | --------------------------------------------------------------------------- |
| `shortlist`   | `List` of `Card`s with `Image`, `Text`, `Button` (open / reply)             |
| `compare`     | `Row` of `Column`s of `Text`, with `Image`                                  |
| `steps`       | `List` of `Row`s with `Icon` and `Text`                                     |
| `facts`       | `List` of `Row`s of `Text` pairs                                            |
| `colours`     | `List` of swatch + `Text` (no A2UI equivalent for the swatch)               |
| `feature`     | `Card` with `Image`, `Text`                                                 |
| `rows`        | `List` of `Row`s with `Icon`, `Text`                                        |
| `universe`    | no equivalent: a Universe room, App or file, drawn from Universe's own data |

**Not supported** (so a producer must not expect them): forms and inputs, free text boxes, checkboxes or sliders; data binding and live updates (a card is fixed when sent); custom components and styling; embedded video or audio; tabs, modals and nested cards; any button except the item's real link (outside page), one "I prefer this" button per item and "Ask {Brick name} to compare these {n}" (fixed, visible, localized messages sent as the person) and the native hand-offs of `universe` cards; scripts, HTML and Markdown inside fields; calendar and reminder buttons; pictures by web address.
