import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const mapEditor: DeepPartial<Translation["mapEditor"]> = {
    sideBar: {
        areaEditor: "Płoninu wobdźěłać",
        entityEditor: "Entita wobdźěłać",
        tileEditor: "Kachlu wobdźěłać",
        trashEditor: "papjernik",
        closeMapEditor: "Mapu zacyniś",
        mapManagerActivated: "Mapowy manager je aktiwny",
        exploreTheRoomActivated: "Wobłuk wužiwać",
        areaEditorActivated: "Płoninu wobdźěłać",
        entityEditorActivated: "Entita wobdźěłać",
        trashEditorActivated: "Papjernik wužiwać",
    },
    properties: {
        silent: {
            label: "němy",
            description: "Žane rozmołwy w nutřkownym dowolić.",
        },
        text: {
            label: "Nadpismo",
            placeholder: "Zapodajće tu tekst, kotryž so pokaza, hdyž z objektom interagujeće.",
        },
        focusable: {
            label: "fokusěrujomne",
            description: "Fokusěrujće kameru při zastupje tutoho wobłuka.",
            zoomMarginLabel: "Zoom-Marge",
            defaultButtonLabel: "Fokusěrowanje na",
        },
        playAudio: {
            label: "Awdiodataju wothrać",
            description: "Awdijo z nastajomnej sylnosću zwuka wothrawać.",
            audioLinkLabel: "Awdiolink",
            audioLinkPlaceholder: "https://xxx.yyy/smthing.mp3",
            defaultButtonLabel: "Hudźbu wothrać",
            volumeLabel: "sylnosć zwuka",
        },
        openWebsite: {
            label: "Link wočinić",
            description: "Wočińće link při zastupje.",
            linkLabel: "Link-URL",
            newTabLabel: "W nowym tabje wočinić",
            trigger: "interakcija",
            triggerMessage: "Toast-powěsć",
            triggerShowImmediately: "Hnydom při zastupje pokazać",
            triggerOnClick: "Jako miniměrowane w delnjej lisćinje startować",
            triggerOnAction: "Akciski toast z powěsću pokazać",
            closable: "Móže so zawrěć",
            allowAPI: "Scripting API dowolić",
            linkPlaceholder: "https://example.com",
            defaultButtonLabel: "Link wočinić",
            width: "šěrokosć",
            policy: "iFrame dowolić",
            policyPlaceholder: "fullscreen",
            errorEmbeddableLink: "Link njeje zapołoženy.",
            messageNotEmbeddableLink: "Tutón link njemóže so zapołožić.",
            warningEmbeddableLink: "Tutón link njemóže so zapołožić.",
            errorInvalidUrl: 'Njepłaćiwa URL. Dyrbi so z "http: /" abo "https: / /" započeć.',
            findOutMoreHere: "Tu zhoniće wjace",
            openPickerSelector: "Wubrać",
            forcedInNewTab: "W nowem tabje wočinić",
        },
        advancedOptions: "Rozšěrjene opcije",
        speakerMegaphone: {
            label: "Podium",
            description: 'Wužiwarjo na podiumje (podij) móža wšěm wobdźělnikam w přisłušnej "Publikum"-wobłuku rěčeć.',
            nameLabel: "Mjeno",
            namePlaceholder: "HłownyPodij",
            disabled: "Podium je za tutu rumnosć znjemóžnjeny ❌",
        },
        listenerMegaphone: {
            label: "Publikum",
            description: "Wužiwarjo w publikumowym wobłuku móža rěčnika na zwjazanym podiumje słyšeć.",
            nameLabel: "Mjeno podiuma",
            namePlaceholder: "MyListenerZone",
            waitingMediaLinkLabel: "Medija, kotra so pokazuje, prjedy hač začina naživo",
            waitingMediaLinkPlaceholder: "https://www… (zapodajće URL medija)",
            waitingMedialLinkError:
                "Zda so, zo je problem ze wotkazom, kotryž sy zapósłał. Prošu přepruwuj jón hišće raz. 🙏",
            waitingMedialLinkHelp: "Prawy wotkaz měł być 'https://monlienmedia.com/…'.",
            waitingSpeaker: "Čaka so na rěčnika 🎤✨",
            disabled: "Publikum je za tutu rumnosć znjemóžnjeny ❌",
        },
        chatEnabled: "Chat aktiwizowany",
        start: {
            label: "startowy wobłuk",
            description: "Hdźež ludźo na karće startuja.",
            nameLabel: "mjeno",
            namePlaceholder: "startowy wobłuk",
            infoAreaName:
                "Mjeno wobłuka so w wuběraku wuchadneho wobłuka wužiwa. Dyrbi na karće jónkróćne być a njesmě prózdne znaki abo specialne znamješka wobsahować.",
        },
        exit: {
            label: "Wuchadny wobłuk",
            description: "Hdźež ludźo kartu wopušća.",
            exitMap: "Kartu wopušćić",
            exitMapStartAreaName: "startowy wobłuk",
        },
        youtube: {
            label: "YouTube-Video wočinić",
            description: "YouTube-Video při zastupje wočinić.",
            error: "Prošu zapodać płaćiwy YouTube-URL",
            disabled: "YouTube-wočinjenje je deaktiwowane.",
        },
        googleDocs: {
            label: "Google Docs wočinić",
            description: "Google Docs při zastupje wočinić.",
            error: "Prošu zapodać płaćiwy Google Docs-URL",
            disabled: "Google Docs-wočinjenje je deaktiwowane.",
        },
        klaxoon: {
            label: "Klaxoon wočinić",
            description: "Klaxoon při zastupje wočinić.",
            error: "Prošu zapodać płaćiwy Klaxoon-URL",
            disabled: "Klaxoon-wočinjenje je deaktiwowane.",
        },
        googleSheets: {
            label: "Google Sheets wočinić",
            description: "Google Sheets při zastupje wočinić.",
            error: "Prošu zapodać płaćiwy Google Sheets-URL",
            disabled: "Google Sheets-wočinjenje je deaktiwowane.",
        },
        googleSlides: {
            label: "Google Slides wočinić",
            description: "Google Slides při zastupje wočinić.",
            error: "Prošu zapodać płaćiwy Google Slides-URL",
            disabled: "Google Slides-wočinjenje je deaktiwowane.",
        },
        eraser: {
            label: "Eraser wočinić",
            description: "Eraser při zastupje wočinić.",
            error: "Prošu zapodać płaćiwy Eraser-URL",
            disabled: "Eraser-wočinjenje je deaktiwowane.",
        },
        googleDrive: {
            label: "Google Drive wočinić",
            description: "Google Drive při zastupje wočinić.",
            error: "Prošu zapodać płaćiwy Google Drive-URL",
            disabled: "Google Drive-wočinjenje je deaktiwowane.",
        },
    },
    areaEditor: {
        editInstructions: "Klikńće na płoninu, zo byšće jeje kajkosće změnili.",
        nameLabel: "mjeno",
        nameLabelPlaceholder: "mjeno",
        areaDescription: "pśedstajenje",
        areaDescriptionPlaceholder: "pśedstajenje",
        addDescriptionField: "Pśedstajenje přidać",
        clickAgainToSelectAnotherZone: "Móžeće znowa kliknyć, zo byšće druhu płoninu wubrał",
    },
    areaEditorInstructions: {
        title: "Kako deluje?",
        description: "Če želite ustvariti novo območje, ga narišite na zemljevidu.",
    },
    entityEditor: {
        itemPicker: {
            searchPlaceholder: "slědźić",
            backToSelectObject: "Wróćo k wubrance",
        },
        trashTool: {
            delete: "Klikńće na objekt, zo byšće jón wotstronił!",
        },
        deleteButton: "wotstronić",
        testInteractionButton: "Interakciju testować",
        buttonLabel: "kneflowe popisanje",
        editInstructions: "Klikńće na objekt, zo byšće jeho kajkosće změnili.",
        selectObject: "Klikńće na objekt, zo byšće jón wuzwolił.",
        objectName: "mjeno",
        objectNamePlaceholder: "mjeno",
        objectDescription: "pśedstajenje",
        objectDescriptionPlaceholder: "pśedstajenje",
        addDescriptionField: "Pśedstajenje přidać",
    },
    settings: {
        loading: "Laden...",
        megaphone: {
            title: "Megaphon",
            description: "Megafon je grat, z kotrymž móžeće Waš hłós přez cyły swět abo rum přenjesć.",
            inputs: {
                spaceName: "mjeno ruma",
                spaceNameHelper:
                    "Mjeno ruma, w kotrymž móže so megafon wužiwać. Hdyž jón prózdne wostajiće, móže so wone po cyłym swěće wužiwać.",
                scope: "wobłuk płaćiwosće",
                world: "swět",
                room: "rum",
                rights: "prawa",
                rightsHelper:
                    "Prawa, kotrež dyrbi wužiwar měć, zo by megafon wužiwać móhł. Hdyž jón prózdny wostajiće, móže kóždy megafon wužiwać.",
                error: {
                    title: "zmylk",
                    save: {
                        success: "Megaphonowe nastajenja wuspěšnje składowane",
                        fail: "Zmylki při składowanju megaphonowych nastajenjow",
                    },
                },
            },
        },
    },
    edit: {
        bots: {
            page: {
                tools: {
                    keyRefused: "Kluč wotpokazany",
                    keyRefusedAt: "Kluč wotpokazany {time}",
                    keyRefusedSince: "Kluč wotpokazany · wot {time}",
                    keyWorking: "Funguje · ličba wěcow: {count}",
                    keyWorkingNoList: "Funguje",
                    keyNotChecked: "Akcije su k dispoziciji · kluč njepřepruwowany",
                    keyPressTest: "Tłóčće na „Testować“, zo byšće kluč přepruwował.",
                    keyCantTell:
                        "{server} nalicuje swoje akcije bjez toho, zo by kluč přepruwował. Přepruwujemy jón, hdyž {bot} wužiwa akciju, kotraž jón trjeba.",
                    untilKeyReplaced:
                        "Doniž so kluč njenarunuje, {bot} wotmołwja bjez {server} a praji to tym, kotřiž so za tym prašeja.",
                    keyDidntWork: "{server} je nowy kluč wotpokazał. Waš prjedawši kluč je hišće składowany.",
                    keyOnAppPage: "Wočińće nałoženje w Apps a wubjerće „Kluč narunać“.",
                    replaceKey: "Kluč narunać",
                    testServer: "Testować",
                    testingServer: "Testuje so…",
                    editServer: "Serwer wobdźěłać",
                    notSortedYet: "Nastroje {server} hišće njejsu zrjadowane. Tłóčće na „Testować“, zo byšće je čitał.",
                    asksForSignIn:
                        "{server} žada sej nětko přizjewjenje. Tłóčće na „Serwer wobdźěłać“, zo byšće je přidał.",
                    extraHeaderRejectedAt: "Přidatny header {time} wotpokazany",
                    extraHeaderRejectedSince: "Přidatny header wotpokazany · wot {time}",
                    extraHeaderWhy:
                        "{server} je přidatny header wotpokazał. Tłóčće na „Serwer wobdźěłać“, zo byšće jón změnił.",
                    borrowedReconnect:
                        "{server} dyrbi so znowa zwjazać. Proś wosobu, kotraž je ći nałoženje dźěliła, zo by je w Apps znowa zwjazała.",
                    borrowedHeader:
                        "{server} je přidatny header wotpokazał. Proś wobsedźerja, zo by serwerowe nastajenja zaktualizował.",
                    headersForNewAddress:
                        "Adresa je so změniła. Zapodajće přidatne header hišće raz abo wotstrońće je.",
                },
            },
        },
    },
};

export default mapEditor;
