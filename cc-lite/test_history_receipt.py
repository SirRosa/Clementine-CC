import copy
import datetime
import unittest
import uuid
import test_turn_events as fixtures
from test_turn_events import A,B
from bridge import record_history,read_turn_events

class History(unittest.TestCase):
 def setUp(self):
  self.fixture=fixtures.Events()
  self.fixture.setUp()
  self.addCleanup(self.fixture.doCleanups)
  self.state=self.fixture.state
  self.job=self.fixture.send(A)["id"]
  now=datetime.datetime.now(datetime.timezone.utc).isoformat()
  def msg(role,text):
   ident=str(uuid.uuid4())
   return dict(role=role,text=text,content_omitted=False,message_id=ident,created_at=now,url=A+"?messageId="+ident)
  self.data=dict(url=A,messages=[msg("user","ordinary text"),msg("assistant","any response")])

 def test_receipt_is_not_readiness_or_tab_close(self):
  req=self.data
  for _ in range(2):
   r=record_history(self.state,self.job,req)
   self.assertEqual(r["status"],"HISTORY_RESPONSE")
   self.assertFalse(r["ready"])
  self.assertEqual([x["kind"] for x in read_turn_events(self.state)["events"]],["HISTORY_RESPONSE"])

 def test_partial_assistant_is_visible_not_finished(self):
  self.data["messages"][1]["content_omitted"]=True
  result=record_history(self.state,self.job,self.data)
  self.assertEqual(result["status"],"HISTORY_REPLY_VISIBLE")
  self.assertFalse(result["ready"])

 def test_rejects_mismatched_target_payload_missing_and_old(self):
  for key,val,ix in (("role","user",1),("text","different",0),("content_omitted",True,0),
                     ("created_at","2000-01-01T00:00:00+00:00",0)):
   req=copy.deepcopy(self.data)
   req["messages"][ix][key]=val
   with self.assertRaises(ValueError):
    record_history(self.state,self.job,req)
  with self.assertRaises(ValueError):
   record_history(self.state,self.job,dict(self.data,url=B))
  self.assertFalse(read_turn_events(self.state)["events"])

if __name__=="__main__":
 unittest.main(verbosity=2)
