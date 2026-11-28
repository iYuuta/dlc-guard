#!/usr/bin/env python3
"""
H&S AI Talent Challenge 2026 — One Retail 02 "Fraicheur & demarque"
Tri des lots frais : retirer / demarquer / controler / ignorer, + taux de demarque.

Architecture 3 couches :
  C1  regle DLC deterministe  -> les 4 classes officielles (auditable, exact)
  C2  prevision de demande    -> remplace le run-rate naif daily_sales
  C3  elasticite promo        -> remise minimale pour ecouler avant DLC
  C4  DLC manquante           -> imputation + routage humain obligatoire

Stdlib uniquement : aucune dependance a installer.
Usage:  python3 fresh_triage.py data/ out/
"""
import csv, sys, os
from datetime import date, timedelta
from collections import defaultdict

LABELS = ["review", "withdraw", "priority", "monitor"]

# ---------------------------------------------------------------- utilitaires
def load(path):
    with open(path, newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))

def d(s):
    return date.fromisoformat(s) if s else None

def f(v, default=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default

def i(v, default=0):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return default

# ------------------------------------------- C2 : prevision de demande (ridge)
def ridge(X, y, lam=1.0):
    """Moindres carres regularises, equations normales + pivot de Gauss. Stdlib."""
    n = len(X[0])
    A = [[0.0] * (n + 1) for _ in range(n + 1)]
    b = [0.0] * (n + 1)
    for row, t in zip(X, y):
        x = list(row) + [1.0]
        for p in range(n + 1):
            b[p] += x[p] * t
            for q in range(n + 1):
                A[p][q] += x[p] * x[q]
    for p in range(n + 1):
        A[p][p] += lam
    for col in range(n + 1):                      # elimination
        piv = max(range(col, n + 1), key=lambda r: abs(A[r][col]))
        A[col], A[piv] = A[piv], A[col]
        b[col], b[piv] = b[piv], b[col]
        if abs(A[col][col]) < 1e-12:
            continue
        for r in range(col + 1, n + 1):
            k = A[r][col] / A[col][col]
            for q in range(col, n + 1):
                A[r][q] -= k * A[col][q]
            b[r] -= k * b[col]
    w = [0.0] * (n + 1)
    for r in range(n, -1, -1):                    # substitution arriere
        s = b[r] - sum(A[r][q] * w[q] for q in range(r + 1, n + 1))
        w[r] = s / A[r][r] if abs(A[r][r]) > 1e-12 else 0.0
    return w

def feats(dow, promo, price, base, traffic):
    return [1.0 if dow == k else 0.0 for k in range(7)] + [promo, price / 100.0, base, traffic]

def fit_demand(inventory, products, stores):
    prod = {p["sku"]: p for p in products}
    strg = {s["store_id"]: s for s in stores}
    X, y = [], []
    for r in inventory:
        p, s = prod.get(r["sku"]), strg.get(r["store_id"])
        if not p or not s:
            continue
        X.append(feats(d(r["date"]).weekday(), 1.0 if r["promo"] in ("true", "1", "True") else 0.0,
                       f(r["price_mad"]), f(p["base_demand"]), f(s["traffic_index"])))
        y.append(f(r["sold_units"]))
    w = ridge(X, y)
    def predict(dow, promo, price, sku, store_id):
        p, s = prod.get(sku), strg.get(store_id)
        if not p or not s:
            return None
        x = feats(dow, promo, price, f(p["base_demand"]), f(s["traffic_index"])) + [1.0]
        return max(0.0, sum(a * b for a, b in zip(w, x)))
    return predict, w

def expected_selloff(predict, lot, days_left):
    """Ecoulement cumule prevu sur les jours restants, jour par jour."""
    start = d(lot["snapshot_date"])
    total = 0.0
    for k in range(max(0, days_left)):
        q = predict((start + timedelta(days=k)).weekday(), 0.0,
                    f(lot["price_mad"]), lot["sku"], lot["store_id"])
        if q is None:
            return None
        total += q
    return total

# ------------------------------------------------- C3 : elasticite promotionnelle
def promo_lift(inventory):
    on = off = 0.0
    n_on = n_off = 0
    for r in inventory:
        if r["promo"] in ("true", "1", "True"):
            on += f(r["sold_units"]); n_on += 1
        else:
            off += f(r["sold_units"]); n_off += 1
    if not n_on or not n_off or not off:
        return 1.0
    return (on / n_on) / (off / n_off)

def markdown_pct(excess, selloff, lift):
    """Remise minimale pour ecouler le surplus avant la DLC, bornee a 50 %.

    Objectif : maximiser le CHIFFRE D'AFFAIRES RECUPERE, pas la marge.
    Sur un lot deja en stock, le cout d'achat est irrecuperable (sunk cost) :
    la seule alternative a la vente remisee est la perte totale. Vendre sous
    le cout reste donc preferable a jeter -- nous le signalons sans l'interdire.
    """
    if excess <= 0:
        return 0.0
    if selloff <= 0 or lift <= 1.0:
        return 0.50                                 # DLC a J+0 : liquidation
    needed = (excess + selloff) / selloff
    if needed <= 1.0:
        return 0.0
    pct = 0.20 * (needed - 1.0) / (lift - 1.0)     # lift observe ~ remise de reference 20 %
    return min(0.50, round(pct, 2))

# ----------------------------------------- C1 + C4 : la regle et ses garde-fous
def triage(lot, products):
    """Retourne (classe, jours_restants, dlc_imputee, motif). Couche auditable."""
    imputed = False
    exp = d(lot["expiry_date"]) if lot["expiry_date"] else None
    if exp is None:                                             # C4
        shelf = i(products.get(lot["sku"], {}).get("shelf_life_days"), 0)
        if shelf:
            exp, imputed = d(lot["snapshot_date"]) + timedelta(days=shelf), True
        # classe officielle : DLC absente => controle humain, jamais d'action auto
        return "review", (exp - d(lot["snapshot_date"])).days if exp else None, imputed, \
               "No expiry date - human check required" + (" (estimated from shelf life, indicative)" if imputed else "")

    qty, sales = f(lot["quantity"]), f(lot["daily_sales"])
    if qty < 0 or sales < 0:
        return "review", None, False, "Negative or out-of-domain value - sent to check"
    days = (exp - d(lot["snapshot_date"])).days
    if days < 0:
        return "withdraw", days, False, f"Expired {-days} day(s) ago - withdraw now"
    if days <= 2 and qty > max(0.0, sales) * max(0, days):
        return "priority", days, False, f"Expires J+{days} - stock {qty:g} exceeds expected sell-off {max(0.0, sales) * max(0, days):g}"
    return "monitor", days, False, f"Expires J+{days} - sell-off covers the stock"

# ---------------------------------------------------------------------- main
def main(data_dir, out_dir):
    lots      = load(os.path.join(data_dir, "fresh_lots.csv"))
    inventory = load(os.path.join(data_dir, "inventory_daily.csv"))
    products  = {p["sku"]: p for p in load(os.path.join(data_dir, "products.csv"))}
    stores    = load(os.path.join(data_dir, "stores.csv"))
    os.makedirs(out_dir, exist_ok=True)

    predict, _ = fit_demand(inventory, list(products.values()), stores)
    lift = promo_lift(inventory)

    preds, actions = [], []
    counts, saved_units, saved_margin, sunk = defaultdict(int), 0.0, 0.0, 0.0
    recovered = avoided_waste = below_cost_units = 0.0

    for lot in lots:
        cls, days, imputed, why = triage(lot, products)
        counts[cls] += 1
        preds.append({"sample_id": lot["lot_id"], "prediction": cls})

        qty, price, cost = f(lot["quantity"]), f(lot["price_mad"]), f(lot["cost_mad"])
        md, excess = 0.0, 0.0
        if cls == "withdraw":
            sunk += qty * cost
        if cls == "priority":
            naive  = max(0.0, f(lot["daily_sales"])) * max(0, days)
            model  = expected_selloff(predict, lot, days)          # C2
            selloff = model if model is not None else naive
            excess  = max(0.0, qty - selloff)
            md      = markdown_pct(excess, selloff, lift)                # C3
            saved_units    += excess
            recovered      += excess * price * (1 - md)      # CA recupere
            avoided_waste  += excess * cost                  # perte evitee
            if price * (1 - md) < cost:
                below_cost_units += excess
        if cls in ("withdraw", "priority", "review"):
            actions.append({
                "lot_id": lot["lot_id"], "store_id": lot["store_id"], "sku": lot["sku"],
                "action": {"withdraw": "WITHDRAW", "priority": "DISCOUNT", "review": "CHECK"}[cls],
                "days_left": "" if days is None else days,
                "quantity": f"{qty:g}",
                "excess_units": f"{excess:.1f}",
                "markdown_pct": f"{md * 100:.0f}",
                "value_at_stake_mad": f"{(excess if cls == 'priority' else qty) * cost:.2f}",
                "dlc_imputed": "oui" if imputed else "non",
                "reason": why,
            })

    actions.sort(key=lambda r: -float(r["value_at_stake_mad"]))
    with open(os.path.join(out_dir, "predictions.csv"), "w", newline="", encoding="utf-8") as fh:
        wr = csv.DictWriter(fh, ["sample_id", "prediction"]); wr.writeheader(); wr.writerows(preds)
    with open(os.path.join(out_dir, "action_list.csv"), "w", newline="", encoding="utf-8") as fh:
        wr = csv.DictWriter(fh, list(actions[0].keys())); wr.writeheader(); wr.writerows(actions)

    total = len(lots)
    print(f"Lots analyses                 : {total}")
    for k in LABELS:
        print(f"  {k:<9} : {counts[k]:>5}  ({counts[k] / total * 100:5.1f} %)")
    print(f"\nC3 lift promo observe         : x{lift:.2f}")
    print(f"Lots a traiter ce matin       : {len(actions)}  (au lieu de {total} = "
          f"{(1 - len(actions) / total) * 100:.1f} % de controles supprimes)")
    print(f"Unites sauvees de la perte     : {saved_units:.0f}")
    print(f"CA recupere (vente remisee)    : {recovered:,.0f} MAD".replace(",", " "))
    print(f"Perte evitee (cout non ecrase) : {avoided_waste:,.0f} MAD".replace(",", " "))
    print(f"  dont vendues sous le cout    : {below_cost_units:.0f} unites "
          f"-- cout deja engage, la vente reste preferable a la perte")
    print(f"Cout deja engage (perimes)     : {sunk:,.0f} MAD -- irrecuperable, "
          f"levier = commander moins".replace(",", " "))
    print(f"\nTop 5 du matin :")
    for r in actions[:5]:
        print(f"  {r['action']:<10} {r['store_id']} {r['sku']} lot {r['lot_id']:<6} "
              f"-{r['markdown_pct']:>3}%  {float(r['value_at_stake_mad']):>8.0f} MAD  {r['reason']}")
    print(f"\n-> {out_dir}/predictions.csv  (benchmark)")
    print(f"-> {out_dir}/action_list.csv   (livrable metier)")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "data",
         sys.argv[2] if len(sys.argv) > 2 else "out")
