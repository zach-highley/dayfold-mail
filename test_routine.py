"""TEST. Synthetic eligibility boundaries."""
import unittest
from connect import item


class TestRoutine(unittest.TestCase):
    def test_multiple_signals_required(self):
        now = 1800000000
        headers = {'from':'no-reply@example.test', 'date':'Fri, 01 Jan 2021 10:00:00 +0000',
                   'message-id':'test@example.test', 'subject':'TEST Flash sale',
                   'list-id':'TEST','list-unsubscribe':'TEST'}
        message = dict(id='1',threadId='1',internalDate='1609500000000',labelIds=['INBOX','CATEGORY_PROMOTIONS'],
                       headers=headers,snippet='TEST Shop now')
        def eligible(**changes):
            return item('TEST',dict(message,**changes),now)['routine']
        self.assertTrue(eligible())
        self.assertFalse(eligible(internalDate=str((now-30*86400)*1000)))
        for key in headers:
            self.assertFalse(eligible(headers={k:v for k,v in headers.items() if k!=key}))
        for extra in ('UNREAD','STARRED','IMPORTANT','CUSTOM'):
            self.assertFalse(eligible(labelIds=message['labelIds']+[extra]))
        for text in ('Shop now?','Shop now. Receipt','Shop now. Please respond','TEST'):
            self.assertFalse(eligible(snippet=text))
        self.assertFalse(eligible(headers={**headers,'reply-to':'test@example.test'}))
        self.assertFalse(eligible(threadId='2'))
