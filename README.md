# Secret Santa au Bec

Site 100 % statique (HTML, CSS, JavaScript) hébergé sur GitHub Pages.

- Les configurations et les invités ne sont stockés que dans le navigateur de l'organisateur (localStorage).
- Chaque tirage est encodé dans la partie `#` du lien partagé. Les attributions y sont chiffrées (AES-GCM, clé dérivée du prénom et d'un sel aléatoire) : c'est un obscurcissement entre amis, pas une protection forte.
- La clé admin n'est présente que sous forme d'empreinte SHA-256.

## Tests

Depuis la racine du dépôt (macOS, WebKit) :

```sh
python3 -m http.server 8765 &
ADMIN_KEY='…' swift tests/run-tests.swift            # tests seuls
ADMIN_KEY='…' swift tests/run-tests.swift captures/  # + captures d'écran
```

La suite vérifie 13 000 tirages (3 à 15 invités), l'encodage et le déchiffrement des liens, le parcours invité complet et l'espace organisateur.
