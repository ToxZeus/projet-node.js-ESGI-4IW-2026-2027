#!/bin/sh
# Actions à distance sur la production, lancées par GitHub Actions (.github/workflows/deploy.yml).
#
# Sur le serveur, la clé SSH de déploiement est déclarée dans ~/.ssh/authorized_keys avec :
#   command="sh /opt/projet-api/deploy/deploy.sh",restrict ssh-ed25519 AAAA... github-actions-projet-api
# Cette clé ne peut donc lancer que ce script : ni shell, ni transfert de port. L'action demandée arrive
# dans SSH_ORIGINAL_COMMAND, et seules celles de la liste ci-dessous sont acceptées.
#
# Utilisable aussi à la main sur le serveur : sh deploy/deploy.sh status
#
# Garde-fou : le déploiement automatique ne met en ligne que des changements de code (apps/, packages/...).
# Si main modifie l'infrastructure (docker-compose, Dockerfile, ce script...), il refuse : ces fichiers décident
# de ce que Docker lance sur le serveur, et l'utilisateur du serveur a les droits root. Hugo relit alors le
# changement et déploie lui-même : cd /opt/projet-api && git pull --ff-only && docker compose up -d --build --wait
#
# Tout le script est dans une fonction : sh la lit en entier avant de l'exécuter, ce qui évite les surprises
# quand « git pull » remplace ce fichier pendant qu'il tourne.

main() {
  set -eu
  cd "$(dirname "$0")/.."

  action="${SSH_ORIGINAL_COMMAND:-${1:-}}"

  # Chemins qui ne contiennent que le code de l'application et sa documentation : ils sont construits dans
  # l'image de l'API (sans privilège ni accès au serveur), ou pas utilisés du tout sur le serveur.
  CODE_ONLY='^(apps/|packages/|\.github/|[^/]+\.md$|package(-lock)?\.json$|tsconfig[^/]*\.json$|vitest\.config\.ts$|\.gitignore$|\.env\.example$)'

  case "$action" in
    deploy)
      # Un seul déploiement à la fois : le suivant attend la fin du précédent.
      exec 9>/tmp/projet-api-deploy.lock
      flock 9
      git fetch --quiet origin main

      # Fichiers qui changent entre la version en ligne et main, hors code de l'application.
      infra=$(git diff --name-only HEAD origin/main | grep -Ev "$CODE_ONLY" || true)
      if [ -n "$infra" ]; then
        echo "Déploiement automatique refusé : main modifie l'infrastructure." >&2
        printf '%s\n' "$infra" | sed 's/^/  /' >&2
        echo "Hugo doit relire ces changements, puis déployer lui-même sur le serveur." >&2
        exit 3
      fi

      git merge --ff-only --quiet origin/main
      echo "Version déployée : $(git log --oneline -1)"
      # --wait échoue si l'API ou la base ne devient pas saine : le déploiement est alors marqué en échec.
      docker compose up -d --build --wait --remove-orphans
      # Supprime les anciennes images de l'API, pour ne pas remplir le disque au fil des déploiements.
      # Seulement celles de ce projet : le serveur héberge d'autres projets, leurs images ne sont pas touchées.
      docker image prune -f --filter "label=com.docker.compose.project=$(basename "$(pwd)")" > /dev/null
      echo "Nouvelles migrations SQL : à appliquer à la main par Hugo (voir README)."
      ;;
    status)
      echo "Version en ligne : $(git log --oneline -1)"
      docker compose ps --format 'table {{.Service}}\t{{.Status}}'
      docker compose exec -T api node -e "fetch('http://127.0.0.1:3000/v1/health').then((r) => r.text()).then(console.log)"
      ;;
    logs)
      # Le dépôt est public, donc les journaux GitHub Actions aussi : les adresses IP et les navigateurs
      # des visiteurs sont masqués avant d'y être affichés.
      docker compose logs --tail 200 --no-color api \
        | sed -E 's/"ip":"[^"]*"/"ip":"***"/g; s/"userAgent":"([^"\\]|\\.)*"/"userAgent":"***"/g'
      ;;
    *)
      echo "Action inconnue : « $action » (attendu : deploy, status ou logs)" >&2
      exit 2
      ;;
  esac
}

main "$@"
exit
