import { expect, it, vi } from "vitest";
import * as requests from "../src/ingest/public-fetch";
import { currentCalls, syncHumanities, programs } from "../src/ingest/humanities";
import { env } from "./support/fixtures";
import { createTestDatabase } from "./support/d1";

const html = '<details><summary>Poster contest</summary><strong>Submissions due</strong>: Fri, January 15, 2027<br><a href="https://docs.google.com/forms/d/form">Submission Form</a></details>';
const today = "2026-12-23";
it("admits only dated, current, unambiguous submission routes", () => {
  expect(currentCalls("taos",html,today)).toHaveLength(1);
  for (const invalid of ["January 15, 2026","February 31, 2027","Today","February 6"]) {
    expect(currentCalls("taos",html.replace("January 15, 2027",invalid),today)).toEqual([]);
  }
  expect(currentCalls("taos",html.replace("docs.google.com","unexpected.example"),today)).toEqual([]);
  const media = '<main>Application available (anticipated) February 17, 2027 Deadline May 5, 2027 <a href="https://grants.gov/search-results-detail/1">Apply</a></main>';
  expect(currentCalls("neh",media,today)).toEqual([]);
  expect(currentCalls("neh",media,"2027-02-17")).toHaveLength(1);
  expect(currentCalls("neh",media.replace("Apply","Applications are closed"),"2027-02-18")).toEqual([]);
});
it("only queues distinct current calls, even if one source fails",async () => {
  const db=createTestDatabase();
  const put=vi.fn(async()=>null);
  const service=env({DB:db.db,MAIL_BUCKET:{put}});
  const fetch=vi.spyOn(requests,"fetchPublicText").mockImplementation(async url=>{
    if (url===programs.neh.url) throw new Error("unavailable");
    return {status:200,finalUrl:url,text:html,etag:null,lastModified:null};
  });
  try {
    const run=()=>syncHumanities(service,new Date(today+"T16:00:00Z"));
    expect(await run()).toEqual({failed:1,ingested:1,unchanged:0});
    expect(await run()).toEqual({failed:1,ingested:0,unchanged:1});
    expect(put).toHaveBeenCalledTimes(1);
    expect(db.sqlite.prepare("SELECT source,status FROM messages").get()).toEqual({source:"humanities",status:"queued"});
  } finally { db.close(); fetch.mockRestore(); }
});
