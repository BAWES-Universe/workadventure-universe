import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatPortuguese: typeof firstChatEnglish = {
    computer: "Tenho meu próprio computador, então posso trabalhar enquanto você estiver fora",
    apps: "Com a sua permissão, uso seus apps, como e-mail e agenda",
    ask: "Como você quer me chamar?",
    later: "Você pode mudar isso depois.",
    names: ["Orvalho", "Raio de lua", "Mancha de sol"],
    type: "Digite um nome",
    save: "Salvar",
    cancel: "Cancelar",
    saved: (name) => `Agora me chamo ${name}.`,
    failed: "Não consegui salvar esse nome. Tente de novo.",
    email: "Leio sua caixa de entrada e escrevo rascunhos de respostas",
    calendar: "Confiro sua agenda e planejo reuniões",
    other: "Conecte este app para eu usá-lo com você",
    connect: "Conectar",
    allow: "Deixar usar",
    more: "Mais apps",
    stopped: "O login foi interrompido. Tente de novo quando quiser.",
    unchecked: "Não consegui verificar se funcionou. Tente de novo.",
    blocked: "A janela de login não abriu. Permita pop-ups e tente de novo.",
    notLet: "Você está conectado, mas não consegui acesso. Tente de novo.",
};
