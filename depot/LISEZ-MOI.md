# La porte de dépôt

Un fichier `.json` poussé dans ce dossier ajoute un script (ou des hooks) à Zak Roll, sans passer par la page admin.

- Le serveur regarde ce dossier toutes les 20 secondes.
- Chaque fichier est ajouté **une seule fois**. Le modifier après coup ne change rien dans l'app.
- La porte ajoute seulement. Elle ne modifie et ne supprime jamais rien.
- Une fois ajouté, le script s'édite et se jette dans la page admin, comme les autres.
- Les dossiers Drive se créent tout seuls, comme pour un script fait à la main.

## Ajouter un script

`depot/noel1.json`

```json
{
  "code": "Noel1",
  "env": "",
  "info": "",
  "pour": "tous",
  "hooks": [
    "Texte du HK1",
    "Texte du HK2"
  ],
  "bodies": ["Texte du body"],
  "ctas": ["Texte du CTA"]
}
```

- `code` : le nom du script (obligatoire). Refusé si un script porte déjà ce code.
- `env` : l'environnement (ex. `Car`). Peut rester vide.
- `info` : la ligne « Info » du script. Peut rester vide.
- `pour` : `"tous"`, ou une liste de courtiers (`["zak", "lau"]`).
- `hooks` : dans l'ordre. Ils reçoivent HK1, HK2, HK3…
- `bodies`, `ctas` : un ou plusieurs.

## Ajouter des hooks à un script qui existe

`depot/noel1-hooks-2.json`

```json
{
  "type": "hooks",
  "script": "Noel1",
  "hooks": ["Texte d'un nouveau hook"]
}
```

- `script` : le code du script qui reçoit les hooks.
- Les hooks se placent après le dernier hook, avec les numéros suivants.

## Savoir si c'est passé

`https://zakroll.adsphere.ca/api/depot/status` (après avoir ouvert la page de l'équipe) donne l'état de chaque fichier : `ajouté`, `en attente` ou `erreur`, avec la raison.

## Bon à savoir

- Le nom du fichier sert d'identifiant du dépôt. Un nom ne sert qu'une fois.
- Ce dépôt GitHub est public : tout ce qui est déposé ici est visible, comme sur la page de l'équipe.
- Si une écriture de la page admin efface par accident un script déposé, la porte le remet. Elle ne remet jamais ce qui a été mis à la corbeille ou supprimé pour de bon.
