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
# Tout le script est dans une fonction : sh la lit en entier avant de l'exécuter, ce qui évite les surprises
# quand « git pull » remplace ce fichier pendant qu'il tourne.

main() {
  set -eu
  cd "$(dirname "$0")/.."

  action="${SSH_ORIGINAL_COMMAND:-${1:-}}"

  case "$action" in
    deploy)
      # Un seul déploiement à la fois : le suivant attend la fin du précédent.
      exec 9>/tmp/projet-api-deploy.lock
      flock 9
      git pull --ff-only --quiet origin main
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
      docker compose logs --tail 200 --no-color api
      ;;
    *)
      echo "Action inconnue : « $action » (attendu : deploy, status ou logs)" >&2
      exit 2
      ;;
  esac
}

main "$@"
exit
