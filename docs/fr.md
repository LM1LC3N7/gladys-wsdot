# WSDOT

Intégration non officielle : alertes routières, temps de parcours, bulletins des cols de montagne et places sans
réservation des Washington State Ferries dans l'État de Washington (États-Unis), lus sur l'API officielle
**WSDOT Traveler Information**.

Données : Washington State Department of Transportation (WSDOT), https://wsdot.wa.gov/traffic/api/. Cette
intégration n'est pas une source officielle et n'est pas approuvée par WSDOT : vérifiez WSDOT avant de partir.

> Cette intégration a été écrite d'après la documentation officielle de l'API et n'a **jamais été testée avec un
> vrai code d'accès** (aucun n'était disponible pendant son écriture) : ses tests utilisent un faux serveur WSDOT
> qui répond comme les services documentés. Les refus d'un code absent ou inconnu ont été vérifiés sur la vraie API.

## Code d'accès

L'API demande un code d'accès gratuit : saisissez votre adresse e-mail sur https://wsdot.wa.gov/traffic/api/ et
WSDOT vous envoie le code par e-mail. Collez-le dans le champ **Code d'accès**. Il est gardé par Gladys dans sa
base, jamais réaffiché, et envoyé seulement à WSDOT (`wsdot.wa.gov`), dans l'adresse de chaque requête comme l'API
l'exige. Il n'apparaît ni dans les journaux, ni dans le statut, ni dans les fichiers de l'intégration.

## Ce que vous pouvez suivre

| Appareil                      | Quoi                                                        | Valeurs                                                  |
| ----------------------------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| Zone d'alertes (jusqu'à 3)    | Un cercle autour d'un point (1 à 100 km) dans l'État        | Alertes en cours, alertes de priorité haute, résumé      |
| Trajet (jusqu'à 6)            | Un trajet à temps de parcours de WSDOT (identifiant ou nom) | Temps de parcours actuel et moyen (minutes)              |
| Col de montagne (jusqu'à 4)   | Snoqualmie, Stevens, White Pass... (identifiant ou nom)     | Température (°F), conditions et restrictions (texte)     |
| Terminal de ferry (jusqu'à 4) | Un terminal de départ des Washington State Ferries          | Places sans réservation de la prochaine traversée, texte |

Trajets, cols et terminaux se tapent par identifiant WSDOT ou par nom tel que WSDOT l'écrit, séparés par des
virgules ; une partie de nom marche si un seul nom WSDOT la contient (« Snoqualmie », « Stevens »). Les noms sont
connus après la première lecture : le statut liste ce qui n'a pas été trouvé, ou ce qui correspond à plusieurs
noms. Un identifiant est suivi même avant la première lecture.

Une alerte compte dans une zone quand son point de début ou de fin est dans le cercle et qu'elle est en cours à
l'heure de la réponse de WSDOT : listée par WSDOT (le service n'envoie que les alertes en cours), pas marquée
fermée, et commencée. L'heure de fin donnée par WSDOT est une estimation : une alerte encore listée après elle
compte encore. « Priorité haute » veut dire une priorité WSDOT Highest ou High (sans tenir compte de la casse).

## Rythme de lecture

- Une requête par type de données pour **tout l'État** (lectures groupées) : ajouter une zone, un trajet ou un
  terminal n'ajoute aucune requête. Seuls les types utilisés par la configuration sont lus.
- Alertes et temps de parcours à l'intervalle (5 à 60 minutes, 10 par défaut) ; ferries à l'intervalle mais au
  moins toutes les 15 minutes (leurs places changent toutes les quelques secondes) ; cols toutes les 30 minutes au
  plus souvent (leurs bulletins changent quelques fois par jour). L'intervalle court du début d'un tour de
  lectures au début du suivant.
- Une requête à la fois, à 2 secondes d'écart. Un redémarrage, une reconnexion, une configuration enregistrée, la
  Découverte et le bouton de test ne lisent pas un type de données plus tôt que son intervalle (l'heure de la
  dernière tentative est gardée dans `/data`) ; une zone ajoutée ou déplacée est évaluée sur les alertes déjà lues.
  Un type de données que la configuration n'utilisait pas encore est lu tout de suite. Une configuration
  enregistrée pendant une requête garde sa réponse, et les types pas encore lus dans ce tour sont lus aussitôt.
- Un 429 (trop de requêtes), une erreur du serveur ou une autre réponse inattendue met ce type de données seul en
  pause, 2 minutes d'abord (10 pour un 429), doublées jusqu'à 6 heures, ou plus quand WSDOT le demande
  (`Retry-After`, jusqu'à 6 heures) ; la pause tient après un redémarrage. Les autres types continuent.

## Valeurs non publiées

Une valeur inconnue reste inconnue, elle n'est pas publiée comme 0 :

- un temps de parcours de 0 minute (WSDOT n'a pas de données sur le trajet) ou absent ;
- une température de col que WSDOT laisse vide ;
- les places sans réservation d'une traversée quand WSF ne les affiche pas, quand la traversée dessert plusieurs
  destinations (le texte donne chacune), ou quand aucune traversée n'est annoncée.

Une donnée périmée n'est pas publiée comme neuve : un temps de parcours de plus de 2 heures, ou un bulletin de col
de plus de 24 heures (heures de WSDOT, jugées par rapport à l'heure de sa réponse), n'est pas envoyé ; un temps
de parcours ou un bulletin de col est envoyé une fois par mise à jour de WSDOT. Une lecture en échec ne publie
rien : Gladys garde les dernières valeurs et le statut dit depuis quand.

Les valeurs des ferries sont celles de l'heure de la dernière lecture (15 minutes au plus) : elles ne sont pas
renvoyées à une reconnexion ni à la création d'un appareil, et quand aucune traversée n'est annoncée Gladys garde
le dernier nombre de places à côté du texte « Aucune traversée annoncée ».

## Code d'accès refusé

Quand tous les types de données utilisés par la configuration refusent le code, aucun ne l'ayant accepté depuis (HTTP 401, ou les réponses 400 que WSDOT donne à
un code inconnu), l'intégration arrête de lire : pas de nouvel essai automatique. Elle relit quand vous changez le
code, ou quand vous pressez **Voir la dernière lecture** (un essai, 5 minutes au moins après la dernière
tentative). Un nouveau code est essayé tout de suite ; après un redémarrage, il est distingué du code refusé par deux
empreintes de 8 bits, qui le confondent une fois sur 65536 (pressez alors le bouton). Un code refusé par un service
alors qu'un autre l'accepte n'est pas pris pour un refus : seul ce service est mis en pause, jusqu'à la fin de la
pause ou un nouveau code.

## Déclencheur de scène

**Nouvelle alerte WSDOT dans une zone** : une alerte en cours apparaît pour la première fois dans une zone, mise à
jour ou commencée dans les 2 dernières heures. La première lecture d'une zone (ou d'une zone déplacée) ne fait
qu'apprendre ce qui s'y trouve. Sans heure crédible dans la réponse de WSDOT, rien ne se déclenche. Filtres : zone,
priorité. Variables : identifiant de l'alerte, catégorie, priorité haute, route, titre (anglais), distance au
centre de la zone. Au plus 10 par zone et par lecture.

## Statut et bouton

Le statut donne, par type de données, l'heure de la dernière lecture, une pause et sa fin, les comptes de chaque
zone, les entrées introuvables et l'heure de la prochaine lecture. **Voir la dernière lecture** montre la même
chose ; il ne lit que pour réessayer un code refusé.

## Vie privée

Les zones (qui peuvent être votre domicile) restent dans la configuration et dans Gladys : WSDOT ne reçoit aucune
position, les alertes de tout l'État sont filtrées ici. `/data` ne garde que des heures, des pauses, une empreinte
salée de chaque zone, les identifiants des alertes déjà vues, les noms que WSDOT donne à ses trajets, cols et
terminaux, et deux empreintes salées de 8 bits d'un code refusé (assez pour voir un nouveau code, inutile pour en
deviner un).

## Limites

- Les textes de WSDOT (titres, conditions, noms) sont en anglais ; les noms et libellés des appareils suivent la
  langue de la configuration.
- Les API de WSDOT et de WSF peuvent changer de format : une réponse illisible ne publie rien et le statut le dit.
