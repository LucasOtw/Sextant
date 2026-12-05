/**
 * Données structurées (JSON-LD) : un bloc de données que le navigateur n'exécute pas, hors du champ de la CSP. `<` est
 * échappé : un texte qui contiendrait « </script> » ne fermerait pas la balise.
 */
export function JsonLd({ data }: { data: object }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}
