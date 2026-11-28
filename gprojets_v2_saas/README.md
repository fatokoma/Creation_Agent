# G-PROJETS MALI — Multi-Agents & RBM (SaaS v2.0)

Site : https://gprojets.org

## Nouveautés v2.0
- Authentification JWT (inscription / connexion)
- Isolation des données par utilisateur (multi-tenant)
- Projets multiples par compte
- Correction du bug des données vides (/api/state)
- Préparation Stripe (Checkout, Portal, Webhooks)

## Démarrage
```bash
npm install
cp .env.example .env
# Éditer .env
npm start
```

## Structure
- server.js — API Express
- lib/auth.js — JWT + utilisateurs
- lib/projects.js — projets multi-tenant
- data/ — données persistées
