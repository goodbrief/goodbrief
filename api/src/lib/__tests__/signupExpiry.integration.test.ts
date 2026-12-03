import {beforeEach,describe,it,expect} from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import {APPROVAL_WINDOW_SQL,REJECTION_CLAIM_SQL} from "../rejectedSignup.js";

const databaseUrl=process.env.MCP_TEST_DATABASE_URL;
const token="00000000-0000-4000-8000-000000000001";
let pool:Pool;
const approve=`UPDATE profiles SET approved=true,approval_token=NULL WHERE user_id=$1 AND approved=false AND approval_token=$2 AND ${APPROVAL_WINDOW_SQL} RETURNING user_id`;
describe.skipIf(!databaseUrl)("Signup expiry and approval races (isolated PostgreSQL)",()=>{
  useBaselineDatabase(databaseUrl, db => { pool = db; });
  beforeEach(async()=>{await pool.query("TRUNCATE profiles CASCADE");});
  const seed=(hours:number,approved=false)=>pool.query("INSERT INTO profiles(user_id,approved,approval_token,created_at) VALUES ('user',$1,$2,now()-$3*interval '1 hour')",[approved,token,hours]);
  it("expires only unapproved profiles at least 24h old",async()=>{
    await seed(23.99);expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(0);
    await pool.query("UPDATE profiles SET created_at=now()-interval '24 hours'");
    expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(1);
    expect((await pool.query("SELECT approved,approval_token,signup_rejected_at FROM profiles")).rows[0]).toMatchObject({approved:false,approval_token:null,signup_rejected_at:expect.any(Date)});
  });
  it("never expires approved users regardless of age",async()=>{
    await seed(1000,true);expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(0);
  });
  it("manual rejection can precede the deadline and remains retryable",async()=>{
    await seed(1);expect((await pool.query(REJECTION_CLAIM_SQL,["user",token])).rowCount).toBe(1);
    expect((await pool.query(REJECTION_CLAIM_SQL,["user",null])).rowCount).toBe(1);
    expect((await pool.query(approve,["user",token])).rowCount).toBe(0);
  });
  it("cannot approve an expired token before the daily sweep",async()=>{
    await seed(25);expect((await pool.query(approve,["user",token])).rowCount).toBe(0);
  });
  for(const winner of ["approval","rejection"]){
    it(`keeps the ${winner} winner when approval and manual denial race`,async()=>{
      await seed(1);
      const first=await pool.connect(),second=await pool.connect();
      try {
        await first.query("BEGIN");
        const winningSql=winner==="approval"?approve:REJECTION_CLAIM_SQL;
        const losingSql=winner==="approval"?REJECTION_CLAIM_SQL:approve;
        expect((await first.query(winningSql,["user",token])).rowCount).toBe(1);
        const losing=second.query(losingSql,["user",token]);
        await first.query("COMMIT");
        expect((await losing).rowCount).toBe(0);
      } finally {await first.query("ROLLBACK");first.release();second.release();}
    });
  }
});
