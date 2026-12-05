import { SITE } from "@/lib/site";

/** Profils de Sextant ailleurs que sur son site : le dépôt public du code. */
const SAME_AS = ["https://github.com/LucasOtw/Sextant"];

/**
 * Données structurées de l'accueil (schema.org) : le nom que Google affiche au-dessus du résultat (« Sextant » plutôt
 * que le domaine) et l'identité qui relie la marque à son adresse, son logo et son dépôt. Google ne les lit que sur
 * l'accueil.
 */
export function homeJsonLd() {
  const home = `${SITE.url}/`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${home}#site`,
        name: SITE.name,
        alternateName: ["sextant.site", "Sextant, recherche d'articles scientifiques"],
        url: home,
        description: SITE.description,
        inLanguage: "fr",
        publisher: { "@id": `${home}#organisation` },
      },
      {
        "@type": "Organization",
        "@id": `${home}#organisation`,
        name: SITE.name,
        url: home,
        logo: `${SITE.url}/icon-512.png`,
        sameAs: SAME_AS,
      },
    ],
  };
}
