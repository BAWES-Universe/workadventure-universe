import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "Seguindo {leader}",
        waitingFollowers: "Aguardando confirmação dos seguidores",
        followed: {
            one: "{follower} está seguindo você",
            two: "{firstFollower} e {secondFollower} estão seguindo você",
            many: "{followers} e {lastFollower} estão seguindo você",
        },
    },
    interactMenu: {
        yes: "Sim",
        no: "Não",
    },
    actionName: "Localizar",
    ask: {
        one: "Pede a {name} para seguir você",
        many: "Pede a {count} pessoas para seguir você",
    },
    request: {
        titleOne: "Você pediu a {name} para seguir você",
        titleMany: "Você pediu a {count} pessoas para seguir você",
        waiting: "Aguardando a resposta",
        anyone: "Quem disser sim começa a seguir você na hora",
        cancel: "Cancelar pedido",
        state: {
            waiting: "Aguardando…",
            following: "Seguindo",
            declined: "Disse não",
        },
    },
    question: {
        title: "{leader} quer que você siga",
        desc: "Seu Woka anda atrás de {leader} até você parar",
        notNow: "Agora não",
        follow: "Seguir",
    },
    stop: "Parar",
    notes: {
        saidNo: "{name} disse não",
        noAnswer: "{name} não respondeu",
        nobodySaidYes: "Ninguém disse sim",
        cancelled: "{leader} cancelou o pedido",
        stoppedLeading: "{leader} parou de guiar",
        timedOut: "O pedido expirou",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name} está indo até você",
        comingLine: "Depois vocês vão juntos para {place}.",
        taking: "{name} está levando você para {place}",
        walksAhead: "{name} vai na frente. Acompanhe.",
        waiting: "Você parou, então {name} está esperando",
        onTheWay: "A caminho de {place}",
        arrived: "Você está em {place}",
        staysHere: "{name} fica aqui com você por enquanto.",
        wentBack: "{name} voltou",
        stillGet: "Você ainda pode chegar a {place}",
        cannotFind: "{name} não encontra um caminho até {place}",
        keepGoing: "Continuar",
        walkMeThere: "Me leve até lá",
        placeGone: "{place} não está mais aqui",
        close: "Fechar",
    },
    menu: {
        cancel: "Cancelar pedido",
        stopLeading: "Parar de guiar",
    },
};

export default follow;
