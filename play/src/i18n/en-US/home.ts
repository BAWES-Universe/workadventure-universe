import type { BaseTranslation } from "../i18n-types";

const home: BaseTranslation = {
    // The five tabs: a bar at the bottom of an upright phone, a rail down the side everywhere else
    tabs: {
        label: "Main",
        chats: "Chats",
        space: "Space",
        map: "Map",
        discover: "Discover",
        you: "You",
        withCount: "{name:string}, {count:number} new",
    },
    sheetHandle: "Drag or press to change the height of this panel",
    close: "Close",
    // The room on screen, whether the player is in it or only looks in
    place: {
        walkIn: "Walk in",
        leave: "Leave",
        leaving: "Leaving the room",
        leaveHint: "Leave this room. You can go on looking in, and nobody sees you.",
        youAreHere: "You're here",
        lookingIn: "Looking in",
        nobodyHere: "Nobody here yet",
        here: "{0:number} here",
        openPeople: "{room:string}: see who is here",
        thisRoom: "This room",
        opening: "Opening {room:string}",
        openingRoom: "Opening the room",
    },
    space: {
        searchPlaceholder: "Rooms and worlds",
        searchLabel: "Search rooms and worlds",
        liveNow: "Live now",
        peopleOnline: "People online",
        seeAll: "See all",
        nobodyElse: "Nobody else is online right now.",
        editRoom: "Edit this room",
        newRoom: "New room",
        yours: "Rooms and worlds in Orbit",
        yoursHint: "Make rooms, choose a map, invite members",
        stars: "{0:number} {{star|stars}}",
    },
    discover: {
        latest: "Things you made",
        latestHint: "Pages, files and apps your Bricks make for you show up here.",
        openAll: "See all",
        templates: "Make your own Brick",
        noTemplates: "Nothing to start from yet.",
        rooms: "Rooms to visit",
        roomsHint: "Rooms, worlds and universes that are open to everyone",
        yourBricks: "Your Bricks",
        yourBricksHint: "Talk to them, or make a new one",
    },
    you: {
        yourBricks: "Your Bricks",
        thingsYouMade: "Things you made",
        yourPage: "Your page",
        invite: "Invite someone",
    },
};

export default home;
