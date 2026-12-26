import type { LegalModule } from "./types";

/**
 * French legal text.
 * MACHINE-TRANSLATED DRAFT: translated from the English version, not reviewed by a lawyer or a native legal translator.
 * The page shows `draftNotice` above it. The operator's refund wording (BRAND_REFUND_POLICY_EN) is shown in English.
 */
export const fr: LegalModule = (b) => {
  const product = b.name;
  const entity = b.legalEntityEn ?? "[Nom de la société à définir]";
  const email = b.supportEmail ?? "[E-mail de contact à définir]";
  const site = b.domain ? ` (${b.domain})` : "";
  const { days, maxProgressPercent: pct } = b.refund;

  return {
    draftNotice: "Traduction automatique en attente de relecture juridique. En cas de divergence, la version anglaise prévaut.",
    terms: {
      title: "Conditions d'utilisation",
      sections: [
        {
          heading: "1. À propos des présentes conditions",
          paragraphs: [
            `${product}${site} (le « Service ») est fourni par ${entity} (« nous »). En vous inscrivant, en vous connectant ou en utilisant le Service, vous acceptez les présentes conditions, notre Politique de confidentialité et notre Politique de remboursement.`,
            "Chaque communauté est gérée par ses administrateurs. Une communauté peut avoir ses propres règles, que vous devez respecter lorsque vous y participez.",
          ],
        },
        {
          heading: "2. Votre compte",
          paragraphs: [
            "Inscrivez-vous avec une adresse e-mail réelle dont vous avez le contrôle et protégez votre moyen de connexion. Les actions effectuées avec votre compte sont considérées comme les vôtres.",
            "Si vous constatez qu'une autre personne utilise votre compte, contactez au plus vite un administrateur de la communauté ou nous-mêmes.",
          ],
        },
        {
          heading: "3. Votre contenu",
          paragraphs: [
            "Vous êtes propriétaire de ce que vous publiez : publications, commentaires, messages privés, ainsi que ce que vous dites et montrez dans les salles en direct. Pour faire fonctionner le Service, vous nous autorisez à stocker, afficher et transmettre ce contenu au sein du Service.",
            "Ne publiez rien d'illégal, de contrefaisant, de harcelant, de haineux, de sexuellement explicite ni de spam, et ne vous faites pas passer pour quelqu'un d'autre. Les administrateurs de la communauté et nous-mêmes pouvons supprimer le contenu qui enfreint ces règles et restreindre ou suspendre des comptes.",
          ],
        },
        {
          heading: "4. Salles en direct",
          paragraphs: [
            "Dans une salle en direct, votre vidéo et votre audio sont transmis en temps réel aux autres personnes présentes dans cette salle. Avant de monter sur scène ou de passer en direct, assurez-vous d'accepter d'être vu et entendu par les autres membres.",
            "N'enregistrez pas et ne partagez pas la vidéo ou l'audio d'autres personnes dans une salle en direct sans leur consentement.",
          ],
        },
        {
          heading: "5. Conditions d'achat",
          paragraphs: [
            "Rejoindre la communauté est gratuit. Certains cours et groupes d'accès sont vendus séparément, sous forme d'achat unique ou d'abonnement récurrent. Un groupe d'accès donne accès à un ensemble d'espaces et de cours dont le contenu peut être mis à jour ou modifié au fil du temps. Certains groupes d'accès sont gratuits ; vous pouvez les rejoindre et les quitter à tout moment. Le prix, la périodicité de facturation, la devise et les taxes sont ceux indiqués sur la page de vente et lors du paiement. Stripe, notre prestataire de paiement, traite les paiements.",
            "Achat unique : chaque achat unique porte sur un cours ou un groupe d'accès, qui est débloqué sur votre compte dès que le paiement aboutit, sans renouvellement. Tant que le cours ou le groupe d'accès n'est pas retiré, vous y conservez l'accès, y compris aux mises à jour que nous y apportons par la suite, sans rien payer de plus.",
            "Abonnements : les abonnements payants sont facturés chaque mois ou chaque année et se renouvellent automatiquement au prix indiqué jusqu'à leur annulation. Vous pouvez annuler à tout moment dans le portail de facturation accessible depuis votre page d'achats. Après annulation, votre accès se poursuit jusqu'à la fin de la période déjà payée. En cas d'échec d'un paiement de renouvellement, votre accès se poursuit pendant une période de grâce (7 jours par défaut) pendant que Stripe réessaie le paiement ; si le paiement échoue toujours à la fin de cette période, votre accès prend fin.",
            "Cours retirés : si nous décidons de retirer un cours déjà vendu, nous en informerons ses élèves par e-mail au moins 30 jours à l'avance, et vous pourrez continuer à étudier pendant cette période. Si un cours acheté en achat unique est retiré dans les 12 mois suivant votre achat, vous pouvez demander un remboursement intégral ; au-delà de 12 mois, nous vous prévenons uniquement, sans remboursement.",
            "Un achat ou un abonnement vous donne, à titre personnel, le droit d'accéder au cours ou au groupe d'accès. Ne cédez pas, ne revendez pas et ne partagez pas votre compte, et n'enregistrez, ne téléchargez, ne copiez ni ne diffusez le contenu payant. Si vous enfreignez ces règles, nous pouvons vous retirer l'accès sans remboursement.",
            "Les prix peuvent changer. Un changement n'affecte pas les achats uniques que vous avez déjà effectués ni la période en cours déjà payée d'un abonnement actif.",
            "Les remboursements sont régis par notre Politique de remboursement (la page /refund de ce site).",
          ],
        },
        {
          heading: "6. Modifications du Service et résiliation",
          paragraphs: [
            "Les fonctionnalités peuvent évoluer et des données peuvent être perdues à la suite de pannes ; conservez donc votre propre copie de tout ce qui est important.",
            "Vous pouvez cesser d'utiliser le Service à tout moment et supprimer votre compte dans l'application ou sur le web (Paramètres). La suppression de votre compte met également fin à votre accès aux cours que vous avez achetés. Elle annule aussi immédiatement vos abonnements payants ; la période déjà payée n'est pas remboursée.",
          ],
        },
        {
          heading: "7. Limitation de responsabilité",
          paragraphs: [
            "Dans les limites autorisées par la loi, le Service est fourni « en l'état ». Nous ne sommes pas responsables des interactions entre membres, du contenu publié par les membres, ni des pertes causées par des événements échappant à notre contrôle raisonnable. Rien dans les présentes conditions ne limite les droits que vous confère la législation sur la protection des consommateurs.",
          ],
        },
        {
          heading: "8. Mises à jour des présentes conditions",
          paragraphs: [
            "Nous pouvons mettre à jour les présentes conditions. Nous vous en informerons dans le Service avant l'entrée en vigueur de toute modification importante. Si vous continuez à utiliser le Service après une mise à jour, vous acceptez les nouvelles conditions.",
          ],
        },
        {
          heading: "9. Nous contacter",
          paragraphs: [`Pour toute question concernant les présentes conditions, écrivez à ${email}.`],
        },
      ],
    },
    privacy: {
      title: "Politique de confidentialité",
      sections: [
        {
          heading: "1. Informations que nous collectons",
          paragraphs: [
            `La présente politique explique comment ${entity} traite vos données personnelles dans le cadre de la fourniture de ${product}.`,
            "Informations de compte : votre adresse e-mail, votre nom, votre avatar, votre biographie et toute autre information de profil que vous ajoutez.",
            "Contenu que vous publiez : publications, commentaires, messages privés, images et fichiers téléversés, inscriptions aux événements et progression dans les cours.",
            "Achats : les cours que vous achetez, le montant et la date du paiement. Le prestataire de paiement traite vos données de carte ; nous ne voyons ni ne conservons jamais votre numéro de carte.",
            "Salles en direct : lorsque vous activez votre caméra ou votre micro, votre vidéo et votre audio sont transmis en temps réel aux autres personnes présentes dans la salle.",
            "Informations sur l'appareil : pour vous envoyer des notifications push, nous conservons le jeton push de votre appareil.",
            "Journaux : à des fins de sécurité et de dépannage, nos serveurs enregistrent des journaux d'accès, tels que les adresses IP et les heures des requêtes.",
          ],
        },
        {
          heading: "2. Comment nous les utilisons",
          paragraphs: [
            "Pour fournir et améliorer le Service : afficher votre profil et votre contenu, débloquer les cours que vous achetez, traiter les remboursements, envoyer des codes de connexion et des e-mails de notification, envoyer des rappels push et prévenir les abus.",
            "Nous ne vendons pas vos données personnelles et ne les utilisons pas à des fins publicitaires.",
          ],
        },
        {
          heading: "3. Services tiers",
          paragraphs: [
            "Pour faire fonctionner le Service, nous partageons les données nécessaires avec les types de prestataires suivants : envoi d'e-mails, stockage de fichiers, notifications push (Apple, Google, Expo) et surveillance des erreurs.",
            "Si une communauté active un assistant IA, ce que vous envoyez à l'assistant est transmis à un fournisseur de modèles d'IA (par exemple Anthropic) pour générer une réponse.",
            "Si vous achetez du contenu payant, notre prestataire de paiement (Stripe) traite le paiement. Nous ne conservons pas votre numéro de carte.",
          ],
        },
        {
          heading: "4. Qui peut voir vos informations",
          paragraphs: [
            "Les membres d'une communauté peuvent voir votre profil public et ce que vous publiez dans cette communauté. Seules les deux personnes d'une conversation privée peuvent la voir.",
            "Les administrateurs de la communauté peuvent voir la liste des membres et leurs profils, et traitent les signalements d'infractions aux règles.",
          ],
        },
        {
          heading: "5. Conservation et suppression",
          paragraphs: [
            "Nous conservons vos informations tant que votre compte existe. Vous pouvez modifier votre profil et supprimer ce que vous avez publié dans l'application ou sur le web. Les historiques d'achat sont conservés aussi longtemps que la loi l'exige.",
            `Vous pouvez supprimer votre compte dans l'application ou sur le web (Paramètres). Vos publications, commentaires et messages restent alors visibles, attribués à un membre supprimé, et les historiques d'achat sont conservés sans votre adresse e-mail. Pour exporter les données de votre compte, écrivez à ${email}.`,
          ],
        },
        {
          heading: "6. Sécurité",
          paragraphs: ["Nous transmettons les données via des connexions chiffrées et limitons l'accès interne à celles-ci. Aucun système ne peut garantir une sécurité absolue."],
        },
        {
          heading: "7. Mineurs",
          paragraphs: ["Le Service ne s'adresse pas aux enfants de moins de 14 ans."],
        },
        {
          heading: "8. Mises à jour de la politique et contact",
          paragraphs: [
            `Nous pouvons mettre à jour la présente politique et vous en informerons dans le Service avant toute modification importante. Pour toute question, écrivez à ${email}.`,
          ],
        },
      ],
    },
    refund: {
      title: "Politique de remboursement",
      sections: [
        {
          heading: "1. Champ d'application",
          paragraphs: [
            `La présente politique s'applique aux cours, groupes d'accès et abonnements achetés séparément sur ${product} ; ${entity} traite les remboursements. Rejoindre la communauté et les groupes d'accès gratuits est gratuit : il n'y a donc rien à rembourser.`,
          ],
        },
        {
          heading: "2. Quand obtenir un remboursement",
          paragraphs: [
            b.refundPolicyText.en ??
              `Achats uniques : dans les ${days} jours suivant l'achat, si vous avez terminé moins de ${pct} % des leçons du cours, vous pouvez demander un remboursement intégral, sans avoir à vous justifier.`,
            "Vous pouvez également demander un remboursement en dehors de ce délai si vous avez été débité deux fois, si un problème technique de notre côté vous empêche d'accéder au cours ou au groupe d'accès et que nous ne pouvons pas le résoudre dans un délai raisonnable, ou si un cours acheté en achat unique est retiré dans les 12 mois suivant votre achat (voir les conditions d'achat dans nos Conditions d'utilisation).",
            `Abonnements : l'annulation d'un abonnement met fin aux renouvellements futurs ; la période déjà payée n'est pas remboursée, sauf disposition légale contraire ou à notre discrétion (écrivez à ${email}). L'accès lié à un abonnement prend fin lorsque l'abonnement se termine (annulation, ou impayé à l'issue du délai de grâce). Si un remboursement ou une contestation de paiement entraîne l'annulation de l'abonnement, l'accès prend fin à ce moment-là.`,
            "Si nous vous avons retiré l'accès parce que vous avez enfreint nos Conditions d'utilisation (par exemple en partageant votre compte ou en diffusant du contenu payant), aucun remboursement n'est accordé.",
          ],
        },
        {
          heading: "3. Comment faire une demande",
          paragraphs: [
            `Écrivez à ${email} en indiquant l'adresse e-mail utilisée pour l'achat, le nom du cours, du groupe d'accès ou de l'abonnement et la date du paiement (ou joignez votre reçu Stripe). Nous répondons sous 5 jours ouvrés.`,
          ],
        },
        {
          heading: "4. Modalités de remboursement",
          paragraphs: [
            "Les remboursements sont effectués sur le moyen de paiement que vous avez utilisé. Le délai de réception dépend de votre banque ou de l'émetteur de votre carte, généralement de 5 à 10 jours ouvrés.",
            "Une fois le remboursement effectué, l'accès financé par ce paiement prend fin. Votre progression dans les cours reste enregistrée sur votre compte, mais vous ne pouvez plus consulter le contenu payant.",
          ],
        },
        {
          heading: "5. Divers",
          paragraphs: [
            "La présente politique n'affecte pas les droits que vous confère la législation sur la protection des consommateurs. Nous pouvons mettre à jour la présente politique ; une mise à jour n'affecte pas les demandes de remboursement présentées avant celle-ci.",
          ],
        },
      ],
    },
  };
};
