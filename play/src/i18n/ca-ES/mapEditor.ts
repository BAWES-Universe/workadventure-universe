import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const mapEditor: DeepPartial<Translation["mapEditor"]> = {
    edit: {
        bots: {
            page: {
                say: {
                    howMuch: "Quant ha de dir {name}?",
                    orInChat: "També pots dir-ho a {name} al xat, en qualsevol moment.",
                    answerMatch: "Adapta't a mi",
                    answerMatchTag: "Els Bricks nous comencen aquí",
                    answerMatchHint: "Comença breu i després aprèn quant t'agrada llegir.",
                    answerShort: "Que sigui breu",
                    answerShortHint: "D'una a tres frases. Més si ho demanes.",
                    answerFull: "Explica-ho tot",
                    answerFullHint: "La resposta completa, amb els motius i els passos.",
                    exampleWith: "Exemple amb «{choice}»",
                    exampleQuestion: "El museu obre els dilluns?",
                    exampleMatch:
                        "No, els dilluns està tancat. Obre dimarts a les 10 h. Vols que ho planifiqui per llavors?",
                    exampleShort: "No, els dilluns està tancat. Obre dimarts a les 10.",
                    exampleFull:
                        "No, els dilluns està tancat, quan es netegen les sales. Obre dimarts a les 10 h i tanca a les 18 h. Per anar-hi: tria un dia de dimarts a diumenge, arriba abans de les 16 h per veure-ho tot i consulta l'horari dels festius abans de sortir.",
                },
            },
        },
    },
    properties: {
        listenerMegaphone: {
            waitingMedialLinkError:
                "Sembla que hi ha un problema amb l'enllaç que has proporcionat. El podries comprovar de nou? 🙏",
            waitingMedialLinkHelp: "L'enllaç correcte hauria de ser 'https://monlienmedia.com/…'.",
            waitingSpeaker: "Esperant el ponent 🎤✨",
        },
    },
};

export default mapEditor;
