# Humanities partners and calls

The [NEH 2020s file](https://catalog.data.gov/dataset/neh-grant-data-2020-2029-csv)
yielded 52 New Mexico awards in the December 2026 snapshot. Grouping by the
recipient name gives this research list. Historical awards never enter D1,
the digest or Notion. Use application numbers in the [award search](https://awardsearch.neh.gov/).

| Recipient | Awards | Recent project | Award ID |
|---|---:|---|---|
| CENTER | 3 | Activating the Archive: Preserving 21st-Century Photography | PW-296794-24 |
| City of Raton | 1 | Shuler Theater Restoration Project | CHA-292092-24 |
| City of Roswell | 1 | Roswell Museum Post Flood Collections Care and Preservation | PDR-307077-25 |
| Couse Foundation, The | 1 | E.I. Couse Original Contact Print Digitization Project | PB-274546-20 |
| Georgia O'Keeffe Museum | 3 | Storage Improvements for Georgia O’Keeffe’s Personal Library at the Georgia O’Keeffe Museum | PF-293261-23 |
| Indian Pueblo Cultural Center | 1 | Energy-Efficient Lighting Environment to Ensure Preventive Conservation of Key Collections, Exhibit, and Storage Areas within the Indian Pueblo Cultural Center | PF-301189-24 |
| Mesa Prieta Petroglyph Project | 1 | Mesa Prieta Project Archaeology Program Support | PB-274238-20 |
| Museum of New Mexico Foundation | 2 | Celestial Bodies: Native Astronomy of the US Southwest | GE-278227-21 |
| National Hispanic Cultural Center Foundation | 2 | Digitizing and Sharing the Art of the National Hispanic Cultural Center (New Mexico) | PW-285132-22 |
| New Mexico Highlands University | 1 | Manitos Community Memory Project Digital Archive | HC-275036-20 |
| New Mexico Humanities Council | 7 | State or Jurisdictional Humanities Program | SO-308766-26 |
| New Mexico State University | 4 | The ‘Insanity’ of Colonialism: Mental Health in New Mexico, 1889-1930 | FT-297290-24 |
| Pueblo of Isleta | 2 | Sustaining Shie’hwif Tue’i Craft Traditions Across Generations | PN-295995-24 |
| SITE Santa Fe | 1 | Connect, Engage, Inspire: Exploring Contemporary Art at SITE Santa Fe through Accessible Virtual Public Programs. | ZPP-284048-22 |
| School for Advanced Research | 2 | Expanding Humanities Programming Capacity at SAR | CHA-295962-24 |
| Taos Center for the Arts | 2 | TCA Radio Hour: Where We Meet | ZDH-283395-22 |
| True Kids 1 | 1 | An Intergenerational Knowledge-Sharing Oral History Project in Taos, NM | PN-296021-24 |
| University of New Mexico | 15 | Rehousing Ethnographic Baskets at the Maxwell Museum Preservation | PG-300665-24 |
| University of New Mexico, Valencia | 1 | Centering Humanities Curriculum around Cultural Relevance at a Small, Rural, Hispanic-Serving Institution | ASB-299498-24 |
| gallupARTS, Inc. | 1 | Gallup New Deal Art Virtual Museum | MN-290242-23 |

## Monitored sources

[Taos Center for the Arts](https://tcataos.org/calls-for-submission/) is a
past radio partner prospect. [NEH Media Projects](https://www.neh.gov/program/media-projects)
is the funding program watch. Only these two approved URLs are fetched.
To add a source, verify its organizer, dated calls and application URL hosts,
then add a parser and a closed-cycle fixture. Never auto-follow the award list.

The normal batch checks dated calls against the Denver calendar. Taos needs a
submission deadline and an application form. NEH also needs a reached opening
date and an official Grants.gov detail link. A closed notice disqualifies it.
The shared ingestion path queues a stable identity for each program, title,
deadline and form URL. D1 deduplication, the normal classifier, confidence,
geography and official link checks still apply. Monitor the failed count in
the workflow step. A failed source cannot prevent processing other sources.
