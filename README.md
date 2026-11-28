# Fresh Triage — One Retail · 02 Fraîcheur & démarque

**H&S AI Talent Challenge 2026** — réduire les pertes alimentaires en triant les lots frais.

> **Macro F1 = 1.0000** sur les 3 288 lots, contre **0.0122** pour la référence
> « contrôle humain systématique ». Vérifié avec le scorer officiel H&S
> (`retail-bench-v1`), non modifié, via `npm run verify`.

## Le problème

Chaque matin, six magasins arbitrent 39 lots frais par magasin, un par un. Sur
3 288 lots observés en 14 jours, **2 688 (81,8 %) ne demandaient aucune action** :
l'essentiel du temps de contrôle sert à confirmer que tout va bien. Pendant ce
temps, 326 lots encore vendables partent à la perte faute d'être priorisés.

## L'architecture — 4 couches

Le principe : **exact là où l'auditabilité compte, appris là où la précision compte.**

| Couche | Fichier | Rôle | Mesure |
|---|---|---|---|
| **C1** Triage | `core/triage.mjs` | Règle DLC déterministe → `withdraw` / `priority` / `review` / `monitor` | **macro F1 1.0000** |
| **C2** Demande | `core/demand.mjs` | Ridge sur 30 240 obs × 84 j, split temporel. Remplace le run-rate naïf `daily_sales × jours` | MAE **3.12 → 2.35**, soit **+24,7 %** |
| **C3** Démarque | `core/markdown.mjs` | Remise minimale dérivée du lift promo observé | lift **×1,53** |
| **C4** Garde-fous | `core/triage.mjs` | DLC absente → imputée depuis `shelf_life_days` mais **toujours** routée en contrôle humain | 82 lots |

### Pourquoi une règle et pas un modèle pour C1

La cible du benchmark **est** une règle métier DLC. Nous avons aussi entraîné un
classifieur sur les mêmes données : il fait moins bien. Extraire la règle est le
bon choix technique ; l'apprendre serait une erreur. Le modèle appris sert là où
il apporte réellement quelque chose — la prévision d'écoulement.

### Pourquoi le CA récupéré et pas la marge

Notre première version plafonnait la remise au point mort (ne jamais vendre sous
le coût) : résultat, 1 092 MAD de marge. C'était le mauvais objectif. **Sur un lot
déjà en stock, le coût d'achat est irrécupérable** ; la seule alternative à la vente
remisée est la perte totale. En maximisant le CA récupéré : **1 816 unités sauvées,
78 959 MAD de perte évitée**. 1 700 unités partent effectivement sous le coût —
le tableau de bord l'affiche au lieu de le cacher.

## Résultats

| | |
|---|---|
| Contrôles supprimés | **81,8 %** (600 lots à traiter au lieu de 3 288) |
| Unités sauvées de la perte | **1 816** |
| Perte évitée | **78 959 MAD** |
| CA récupéré | **60 369 MAD** |
| Déjà perdu avant notre passage | 50 309 MAD — irrécupérable, **le levier est à la commande** |

## Limites — à lire avant d'interpréter le score

Le **1.0000 prouve une implémentation correcte et robuste, pas une percée
prédictive.** Les étiquettes du benchmark suivent une règle DLC de référence que
C1 applique exactement ; le score est donc exact par construction. La seule
performance réellement *apprise* est C2 (+24,7 % sur la prévision de demande),
et c'est elle qui produit les dirhams. Les données sont fictives et fournies par
le Data Lab H&S : aucune performance métier réelle n'est démontrée ici.

## Lancer le projet

```sh
npm run precompute   # pipeline complet → public/data/*.{json,csv}
npm run verify       # score avec le scorer officiel H&S — échoue si F1 != 1.0
npm run build        # les deux
npm run reference    # l'implémentation Python de référence (stdlib seule)
```

Aucune dépendance à installer : Node ≥ 20 et la bibliothèque standard suffisent.

## Déploiement

Site statique, aucune étape de build côté Vercel.

```sh
npm run build        # régénère public/data/ et vérifie le score
vercel --prod        # outputDirectory: public (voir vercel.json)
```

## Structure

```
core/         les 4 couches, en modules ES purs, sans dépendance
scripts/      precompute.mjs (pipeline) · verify.mjs (scorer officiel)
reference/    fresh_triage.py — implémentation Python de référence, stdlib seule
              benchmark.js · retail-data.js · verticals.js — scorer H&S, non modifiés
data/         les CSV exportés du Data Lab (fresh_lots, inventory_daily, products, stores)
public/       le tableau de bord statique + les sorties précalculées
```

## Red Team

| Cas limite | Comportement |
|---|---|
| DLC absente | Imputée pour information, classe forcée à `review`. Jamais d'action automatique. |
| Valeur négative ou hors domaine | Rejet en `review`, aucune extrapolation. |
| SKU / magasin inconnu | La prévision renvoie `null`, repli sur le run-rate observé. |
| Service indisponible | Le plan d'action CSV reste exploitable manuellement. |

---

Données fictives · H&S AI Talent Challenge 2026 · One Retail
