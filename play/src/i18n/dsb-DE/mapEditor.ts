import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const mapEditor: DeepPartial<Translation["mapEditor"]> = {
    sideBar: {
        areaEditor: "Areal wobźěłaś",
        entityEditor: "Entitu wobźěłaś",
        tileEditor: "Kachlu wobźěłaś",
        trashEditor: "Zbórk",
        closeMapEditor: "Mapu zacyniś",
        mapManagerActivated: "Mapowy manager je aktiwěrowany",
        exploreTheRoomActivated: "Wobłuk wužiwaś",
        areaEditorActivated: "Areal wobźěłaś",
        entityEditorActivated: "Entitu wobźěłaś",
        trashEditorActivated: "Zbórk wužiwaś",
    },
    properties: {
        silent: {
            label: "Śichy wobceŕk",
            description: "Rozgrona nutśi zakazaś.",
        },
        text: {
            label: "Nadpismo",
            placeholder: "Napišćo how tekst, ako se pokažo, gaž z objektom interagěrujśo.",
        },
        focusable: {
            label: "Dajo se fokusěrowaś",
            description: "Fokusěrujśo kameru na ten areal, gaž stupijośo nutś.",
            zoomMarginLabel: "Zoom-marža",
            defaultButtonLabel: "Fokusěrowaś na",
        },
        playAudio: {
            label: "Zukowu dataju wótegraś",
            description: "Audio wótegraś z głosnosću, ak dajo se nastajiś.",
            audioLinkLabel: "Audiolink",
            audioLinkPlaceholder: "https://xxx.yyy/smthing.mp3",
            defaultButtonLabel: "Muziku wótegraś",
            volumeLabel: "Głosnosć",
        },
        openWebsite: {
            label: "Link wótcyniś",
            description: "Wótcyńśo link, gaž stupijośo nutś.",
            linkLabel: "Link-URL",
            newTabLabel: "We nowem woknje wótcyniś",
            trigger: "Interakcija",
            triggerMessage: "Toast-powěsć",
            triggerShowImmediately: "Ned pokazaś, gaž stupijośo nutś",
            triggerOnClick: "Startowaś miniměrowane we dołojcnej bałce",
            triggerOnAction: "Akcijowy toast z powěsću pokazaś",
            closable: "Móžo se zacyniś",
            allowAPI: "API dowóliś",
            linkPlaceholder: "https://example.com",
            defaultButtonLabel: "Link wótcyniś",
            width: "Šyrokosć",
            policy: "iFrame dowóliś",
            policyPlaceholder: "fullscreen",
            errorEmbeddableLink: "Link njedajo se zatwariś",
            messageNotEmbeddableLink: "Ten link njedajo se zatwariś.",
            warningEmbeddableLink: "Ten link njedajo se zatwariś.",
            errorInvalidUrl: 'Njepłaśeca URL. Wóna musy se zachopiś z "http://" oder "https://".',
            findOutMoreHere: "How zgónijośo wěcej",
            openPickerSelector: "Wuzwóleński wuběraŕ wótcyniś",
            forcedInNewTab: "W nowem woknje wótcyniś",
        },
        advancedOptions: "Rozšyrjone opcije",
        speakerMegaphone: {
            label: "Podium",
            description:
                'Wužywarje na podiumje (pódij) mógu wšym wobźělnikam w pśisłušnej "Publikum"-wobceŕku powědaś.',
            nameLabel: "Mě",
            namePlaceholder: "HłownePódij",
            disabled: "Podium jo za toś ten rum znjemóžnjony ❌",
        },
        listenerMegaphone: {
            label: "Publikum",
            description: "Wužywarje w publikumowem wobceŕku mógu powědarja na zwězanem podiumje słyšaś.",
            nameLabel: "Mě podiuma",
            disabled: "Publikum jo za toś ten rum znjemóžnjony ❌",
            namePlaceholder: "Mója pśisłuchaŕska cona",
            waitingMediaLinkLabel: "Media, kótara se pokazujo, nježli žywy pśenos se zachopje",
            waitingMediaLinkPlaceholder: "https://www… (zapódajśo URL medijow)",
            waitingMedialLinkError:
                "Zda se, až jo problem z wótkazom, kótaryž sy pósłał. Prošu pśekontrolěruj jen hyšći raz. 🙏",
            waitingMedialLinkHelp: "Pšawy wótkaz by mjał byś 'https://monlienmedia.com/…'.",
            waitingSpeaker: "Caka se na powědarja 🎤✨",
        },
        chatEnabled: "Chat jo aktiwěrowany",
        start: {
            label: "Startowy wobceŕk",
            description: "Městnosć, źož luźe se na kórśe zjawiju.",
            nameLabel: "Mě",
            namePlaceholder: "Startowy wobceŕk",
            infoAreaName:
                "Mě wobcerka se w wuběraku wuchodnego wobcerka wužywa. Musy na kórśe jadnore być a njesmě prozne znamuška abo specialne znamješki wopśimowaś.",
        },
        exit: {
            label: "Wuchod",
            description: "Městnosć, źož luźe kórtu spušćiju.",
            exitMap: "Kórtu spušćiś",
            exitMapStartAreaName: "Startowy wobceŕk",
        },
        youtube: {
            label: "YouTube-wideo wótcyniś",
            description: "YouTube-wideo wótcyniś, gaž stupijośo nutś.",
            error: "Prošu zapodaś płaćiwy YouTube-URL",
            disabled: "YouTube-wótcynjenje je deaktiwěrowane.",
        },
        googleDocs: {
            label: "Google Docs wótcyniś",
            description: "Google Docs wótcyniś, gaž stupijośo nutś.",
            error: "Prošu zapodaś płaćiwy Google Docs-URL",
            disabled: "Google Docs-wótcynjenje je deaktiwěrowane.",
        },
        klaxoon: {
            label: "Klaxoon wótcyniś",
            description: "Klaxoon wótcyniś, gaž stupijośo nutś.",
            error: "Prošu zapodaś płaćiwy Klaxoon-URL",
            disabled: "Klaxoon-wótcynjenje je deaktiwěrowane.",
        },
        googleSheets: {
            label: "Google Sheets wótcyniś",
            description: "Google Sheets wótcyniś, gaž stupijośo nutś.",
            error: "Prošu zapodaś płaćiwy Google Sheets-URL",
            disabled: "Google Sheets-wótcynjenje je deaktiwěrowane.",
        },
        googleSlides: {
            label: "Google Slides wótcyniś",
            description: "Google Slides wótcyniś, gaž stupijośo nutś.",
            error: "Prošu zapodaś płaćiwy Google Slides-URL",
            disabled: "Google Slides-wótcynjenje je deaktiwěrowane.",
        },
        eraser: {
            label: "Eraser wótcyniś",
            description: "Eraser wótcyniś, gaž stupijośo nutś.",
            defaultButtonLabel: "Eraser",
            error: "Prošu zapodaś płaćiwy Google Eraser-URL",
            disabled: "Eraser-wótcynjenje je deaktiwěrowane.",
        },
        googleDrive: {
            label: "Google Drive wótcyniś",
            description: "Google Drive wótcyniś, gaž stupijośo nutś.",
            error: "Prošu zapodaś płaćiwy Google Drive-URL",
            disabled: "Google Drive-wótcynjenje je deaktiwěrowane.",
        },
    },
    areaEditor: {
        editInstructions: "Klikniśo na wobceŕk, aby jogo kakosći pśeměnili.",
        nameLabel: "Mě",
        nameLabelPlaceholder: "Mě",
        areaDescription: "Pśedpokładny opis",
        areaDescriptionPlaceholder: "Pśedpokładny opis",
        addDescriptionField: "Opis pśidaś",
        clickAgainToSelectAnotherZone: "Móžośo znowego kliknuś, aby drugi wobcerk wubrał",
    },
    entityEditor: {
        itemPicker: {
            searchPlaceholder: "Slěźiś",
            backToSelectObject: "Slědk k wuzwólonemu objektoju",
        },
        trashTool: {
            delete: "Klikniśo na objekt, aby jen wulašowali!",
        },
        deleteButton: "Wulašowaś",
        testInteractionButton: "Interakciju testowaś",
        buttonLabel: "Wopismo bublina",
        editInstructions: "Klikniśo na objekt, aby jogo kakosći pśeměnili.",
        selectObject: "Klikniśo na objekt, aby jen wuzwólili",
        objectName: "Mě",
        objectNamePlaceholder: "Mě",
        objectDescription: "Pśedpokładny opis",
        objectDescriptionPlaceholder: "Pśedpokładny opis",
        addDescriptionField: "Opis pśidaś",
    },
    settings: {
        loading: "Lodujo se...",
        megaphone: {
            title: "Megafon",
            description: "Megafon jo rěd, z kótarymž móžośo swój głos wusćełaś pó cełem swěśe abo we jadnej śpě.",
            inputs: {
                spaceName: "Mě śpy",
                spaceNameHelper:
                    "Mě śpy, źož megafon móžo se wužywaś. Gaž wóstajijośo to pólo prozne, ga móžo se wón we cełem swěśe wužywaś.",
                scope: "Wobcerjenje wužyśa",
                world: "Swět",
                room: "Śpa",
                rights: "Pšawa",
                rightsHelper:
                    "Pšawa, ako wužywaŕ musy měś, aby megafon wužywał. Gaž wóstajijośo to pólo prozne, ga buźo kuždy móc megafon wužywaś.",
                error: {
                    title: "Zmólka",
                    save: {
                        success: "Nastajenja megafona su zachowane",
                        fail: "Zmólka pśi zapisanju nastajenjow megafona",
                    },
                },
            },
        },
    },
    edit: {
        bots: {
            page: {
                tools: {
                    keyRefused: "Kluc wótpokazany",
                    keyRefusedAt: "Kluc wótpokazany {time}",
                    keyRefusedSince: "Kluc wótpokazany · wót {time}",
                    keyWorking: "Funkcioněrujo · licba wěcow: {count}",
                    keyWorkingNoList: "Funkcioněrujo",
                    keyNotChecked: "Akcije su k dispoziciji · kluc njepśeglědany",
                    keyPressTest: "Tłocćo na „Testowaś“, aby kluc pśeglědał.",
                    keyCantTell:
                        "{server} nalicyjo swóje akcije bźez togo, až by kluc pśeglědał. Pśeglědajomy jen, gaž {bot} wužywa akciju, kótaraž jen trjeba.",
                    untilKeyReplaced:
                        "Až se kluc njewuměnijo, {bot} wótegrona bźez {server} a groni to tym, kenž se za tym pšašaju.",
                    keyDidntWork: "{server} jo nowy kluc wótpokazał. Waš pjerwjejšny kluc jo hyšći skłaźony.",
                    keyOnAppPage: "Wócyńśo nałoženje w Apps a wubjeŕśo „Kluc wuměniś“.",
                    replaceKey: "Kluc wuměniś",
                    testServer: "Testowaś",
                    testingServer: "Testujo se…",
                    editServer: "Serwer wobźěłaś",
                    notSortedYet: "Rědy {server} hyšći njejsu zrědowane. Tłocćo na „Testowaś“, aby je cytał.",
                    asksForSignIn: "{server} pomina se něnto pśizjawjenje. Tłocćo na „Serwer wobźěłaś“, aby je pśidał.",
                    extraHeaderRejectedAt: "Pśidatny header {time} wótpokazany",
                    extraHeaderRejectedSince: "Pśidatny header wótpokazany · wót {time}",
                    extraHeaderWhy:
                        "{server} jo pśidatny header wótpokazał. Tłocćo na „Serwer wobźěłaś“, aby jen změnił.",
                    borrowedReconnect:
                        "{server} musy se znowego zwězaś. Pšos wósobu, kótaraž jo śi nałoženje źěliła, aby jo w Apps znowego zwězała.",
                    borrowedHeader:
                        "{server} jo pśidatny header wótpokazał. Pšos wobsejźarja, aby serwerowe nastajenja aktualizěrował.",
                    headersForNewAddress:
                        "Adresa jo se změniła. Zapódajśo pśidatne header hyšći raz abo wótwónoźćo je.",
                },
            },
        },
    },
};

export default mapEditor;
