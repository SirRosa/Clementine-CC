import json
import tempfile
import unittest
from pathlib import Path
import bridge

A="https://chatgpt.com/c/00000000-0000-0000-0000-000000000001"
B="https://chatgpt.com/c/00000000-0000-0000-0000-000000000002"

class Events(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory()
  self.addCleanup(self.tmp.cleanup)
  self.state=Path(self.tmp.name)
  (self.state/"config.json").write_text(json.dumps(dict(mode="live",url=A,background_tab=True,continuous=True,direct_url=True)))
  self.arm={}
  self.op("arm",origin="https://chatgpt.com/*",version=8)

 def op(self, op, url=A, **kw):
  return bridge.operate(self.state,dict(op=op,url=url,**kw),self.arm)

 def send(self,url):
  key=bridge.enqueue(self.state,"ordinary text",url=url)["id"]
  self.assertEqual(self.op("pending")["pendingId"],key)
  job=self.op("claim",url,expectedId=key)["job"]
  self.assertTrue(self.op("finish",url,id=key,lease=job["lease"],outcome="CLICKED_UNVERIFIED",reason="SEND_CLICK_RETURNED")["repeat"])
  return job

 def ev(self,job,kind):
  return dict(id=job["id"],lease=job["lease"],kind=kind)

 def test_parallel_and_idempotent(self):
  a=self.send(A)
  self.op("pending",events=[self.ev(a,"DELIVERED")])
  b=self.send(B)
  self.op("pending",events=[self.ev(b,"DELIVERED"),self.ev(b,"TURN_FINISHED"),self.ev(b,"TAB_CLOSED")])
  self.assertEqual(bridge.status(self.state,a["id"])["status"],"DELIVERED")
  self.op("pending",events=[self.ev(a,"DELIVERED"),self.ev(a,"TURN_FINISHED"),self.ev(a,"TAB_LEFT_OPEN")])
  evs=bridge.read_turn_events(self.state)
  self.assertEqual([x["kind"] for x in evs["events"]],
    ["DELIVERED","DELIVERED","TURN_FINISHED","TAB_CLOSED","TURN_FINISHED","TAB_LEFT_OPEN"])
  self.assertEqual(bridge.read_turn_events(self.state,evs["cursor"])["events"],[])

 def test_finish_not_fabricated_and_lease(self):
  a=self.send(A)
  for events in ([self.ev(a,"TURN_FINISHED")],[self.ev(a,"TAB_CLOSED")],[dict(self.ev(a,"DELIVERED"),lease="wrong")]):
   with self.assertRaises(ValueError):
    self.op("pending",events=events)
  self.assertEqual(bridge.read_turn_events(self.state)["events"],[])

 def test_busy_reject_releases_session(self):
  key=bridge.enqueue(self.state,"test",url=A)["id"]
  self.op("pending")
  self.assertTrue(self.op("decline",expectedId=key,reason="BUSY_OR_DIALOG")["repeat"])
  self.assertEqual(bridge.status(self.state,key)["status"],"NOT_SENT")
  self.send(B)

if __name__=="__main__":
 unittest.main(verbosity=2)

