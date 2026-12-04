# Chromium Safari — host it so every site works on your phone

1. Put these files in a GitHub repo: server.js, package.json, ios26-demo.html, Dockerfile, render.yaml
2. On render.com: New > Blueprint > pick the repo. It builds the Dockerfile and creates SERVER_TOKEN for you.
3. In the service's Environment tab, copy the SERVER_TOKEN value.
4. Open on your phone:  https://YOUR-SERVICE.onrender.com/?token=THE_TOKEN

(Any host that runs a Docker container works: Fly.io, Railway, a VPS. Give it 1 GB RAM or more.)

Notes: the token stops strangers using your browser. Private/local addresses are blocked unless ALLOW_LOCAL=1.
Do not share the link with the token in it.
