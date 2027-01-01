import type en from "../en-US/slides";
const slides: typeof en = {
    list: "Diapositives",
    slide: "Diapositive {page}",
    countOne: "1 diapositive",
    countFew: "{count} diapositives",
    count: "{count} diapositives",
    progress: "Diapositive {page} sur {count}",
    failed: "Impossible d’ouvrir ces diapositives ici",
    password: "Le fichier est protégé par un mot de passe. Téléchargez-le pour l’ouvrir sur votre appareil.",
    invalid: "Impossible de lire le fichier de diapositives. Téléchargez-le et essayez de l’ouvrir sur votre appareil.",
    unsupported:
        "Ces diapositives contiennent des éléments qui ne peuvent pas être affichés ici. Téléchargez le fichier pour l’ouvrir sur votre appareil.",
    size: "Le fichier est trop volumineux pour être affiché ici. Téléchargez-le pour l’ouvrir sur votre appareil.",
    download: "Télécharger",
};
export default slides;
