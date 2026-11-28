# H&S AI Talent Challenge — référence de départ (non IA)
# Données synthétiques. Ne pas utiliser pour des décisions réelles.
import csv, argparse
from pathlib import Path

def predict(row):
    # TODO : remplacez cette référence par votre solution, sans utiliser les labels.
    return "review"

def main():
    parser = argparse.ArgumentParser(description="H&S benchmark starter")
    parser.add_argument("--input", default="hns-fresh-evaluation-inputs.csv")
    parser.add_argument("--output", default="hns-fresh-predictions.csv")
    args = parser.parse_args()
    if Path(args.input).resolve() == Path(args.output).resolve():
        raise ValueError("Les fichiers entrée et sortie doivent être différents")
    with open(args.input, encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        required = ["sample_id","expiry_date","quantity","daily_sales"]
        if not set(required).issubset(reader.fieldnames or []):
            raise ValueError("Colonnes requises absentes")
        predictions, seen = [], set()
        for row in reader:
            key = row["sample_id"]
            if not key or key in seen:
                raise ValueError("sample_id vide ou dupliqué")
            seen.add(key)
            predictions.append({"sample_id": key, "prediction": predict(row)})
    if not predictions:
        raise ValueError("Aucune observation")
    with open(args.output, "w", encoding="utf-8", newline="") as target:
        writer = csv.DictWriter(target, fieldnames=["sample_id", "prediction"])
        writer.writeheader()
        writer.writerows(predictions)
    print(f"{len(predictions)} predictions ecrites dans {args.output}")

if __name__ == "__main__":
    main()
