import type { ReplyCard } from "./types";

/**
 * Made-up examples: fictional shops (`*.example`), no real people, rooms or pictures. They are the same cards the mock
 * shows, for tests and for drawing the cards in the game without a Brick.
 */

export const lampShortlist: ReplyCard = {
    kind: "shortlist",
    title: "3 desk lamps",
    compare: true,
    items: [
        {
            title: "Lumo Fold Lamp",
            source: "Lumo Store",
            price: "KWD 14.500",
            rating: 4.6,
            caption: "Warm light, folds flat",
            link: "https://lumo-store.example/fold",
            picture: { source: "page", media: "fixture-lamp-fold" },
        },
        {
            title: "Mush Mini",
            source: "Atelier Home",
            price: "KWD 9.900",
            rating: 4.4,
            caption: "Soft glow, runs on battery",
            link: "https://atelier-home.example/mush",
            picture: { source: "page", media: "fixture-lamp-mush" },
        },
        {
            title: "Classic Arm Lamp",
            source: "Brightdesk",
            price: "KWD 22.000",
            rating: 4.8,
            caption: "Bendable arm, heavy base",
            link: "https://brightdesk.example/arm",
        },
    ],
};

export const lampShortlistAr: ReplyCard = {
    kind: "shortlist",
    title: "٣ مصابيح مكتب",
    compare: true,
    items: [
        {
            title: "مصباح لومو القابل للطي",
            source: "Lumo Store",
            price: "14.500 د.ك",
            rating: 4.6,
            caption: "ضوء دافئ، ينطوي ليصبح مسطحًا",
            link: "https://lumo-store.example/fold",
        },
        {
            title: "مصباح الفطر الصغير",
            source: "Atelier Home",
            price: "9.900 د.ك",
            rating: 4.4,
            caption: "ضوء ناعم، يعمل بالبطارية",
            link: "https://atelier-home.example/mush",
        },
    ],
};

export const lampCompare: ReplyCard = {
    kind: "compare",
    title: "Compare 3 lamps",
    best: { column: 0, reason: "Best for a small desk: Lumo Fold, because it folds flat" },
    columns: [
        { title: "Lumo Fold", source: "Lumo Store", link: "https://lumo-store.example/fold" },
        { title: "Mush Mini", source: "Atelier Home", link: "https://atelier-home.example/mush" },
        { title: "Classic Arm", source: "Brightdesk", link: "https://brightdesk.example/arm" },
    ],
    rows: [
        { label: "Size", values: ["Folds flat", "Small", "Big base"] },
        { label: "Power", values: ["Plug", "Battery", "Plug"] },
        { label: "Rating", values: ["★ 4.6", "★ 4.4", "★ 4.8"] },
        { label: "KWD", values: ["14.500", "9.900", "22.000"] },
    ],
};

export const passportSteps: ReplyCard = {
    kind: "steps",
    title: "Renew passport · 2 of 4 done",
    steps: [
        { label: "Book the appointment", state: "done" },
        { label: "Print the form", state: "done" },
        { label: "Get 2 photos", state: "next" },
        { label: "Go to the office", state: "todo" },
    ],
};

export const flightFacts: ReplyCard = {
    kind: "facts",
    title: "Flight booked",
    facts: [
        { label: "Flight", value: "Kuwait to London" },
        { label: "Leaves", value: "Thu 10 Dec, 8:40 AM" },
        { label: "Seat", value: "23A" },
        { label: "Bag", value: "1 × 23 kg" },
    ],
    link: "https://airline.example/booking",
};

export const universeColours: ReplyCard = {
    kind: "colours",
    title: "Universe colours",
    colours: [
        { name: "Ink", hex: "#14121E" },
        { name: "Violet", hex: "#8629fc" },
        { name: "Blue", hex: "#4156F6" },
        { name: "Lilac", hex: "#C4B5FD" },
        { name: "Coral", hex: "#E96D51" },
        { name: "Green", hex: "#4ADE80" },
    ],
};

export const featureCard: ReplyCard = {
    kind: "feature",
    title: "The Lumo Fold Lamp",
    caption: "Warm light, folds flat",
    source: "Lumo Store",
    link: "https://lumo-store.example/fold",
    picture: { source: "made", media: "fixture-made-lamp" },
};

export const rowsCard: ReplyCard = {
    kind: "rows",
    title: "Where to start",
    rows: [
        { icon: "room", label: "The lounge", caption: "Meet people" },
        { icon: "app", label: "Notes", caption: "Keep your lists" },
        { icon: "file", label: "Welcome guide", link: "https://guide.example/welcome" },
    ],
};

export const roomCard: ReplyCard = {
    kind: "universe",
    target: "room",
    id: "fixture/lounge",
    label: "Lounge, Example HQ",
};

/** One of each kind, in the order the mock shows them. */
export const oneOfEachKind: ReplyCard[] = [
    lampShortlist,
    lampCompare,
    passportSteps,
    flightFacts,
    universeColours,
    featureCard,
    rowsCard,
    roomCard,
];
