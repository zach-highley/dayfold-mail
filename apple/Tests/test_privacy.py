"""Offline checks for the two Apple apps' shared privacy declaration."""
from pathlib import Path
import plistlib
import unittest


APPLE = Path(__file__).resolve().parents[1]
TYPE = 'NSPrivacyCollectedDataType'
FUNCTION = TYPE + 'PurposeAppFunctionality'
ANALYTICS = TYPE + 'PurposeAnalytics'


class PrivacyReport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = plistlib.loads((APPLE / 'Shared/PrivacyInfo.xcprivacy').read_bytes())

    def test_no_tracking(self):
        self.assertIs(self.manifest['NSPrivacyTracking'], False)
        self.assertEqual(self.manifest['NSPrivacyTrackingDomains'], [])

    def test_review_workspace_only(self):
        expected = {
            'EmailAddress', 'EmailsOrTextMessages', 'PhotosorVideos',
            'AudioData', 'OtherUserContent', 'UserID', 'ProductInteraction',
        }
        rows = self.manifest[TYPE + 's']
        self.assertCountEqual([row[TYPE] for row in rows], [TYPE + item for item in expected])
        for row in rows:
            with self.subTest(item=row[TYPE]):
                self.assertIs(row[TYPE + 'Linked'], True)
                self.assertIs(row[TYPE + 'Tracking'], False)
                purposes = [FUNCTION]
                if row[TYPE] == TYPE + 'ProductInteraction':
                    purposes.append(ANALYTICS)
                self.assertCountEqual(row[TYPE + 'Purposes'], purposes)

    def test_required_reasons(self):
        key = 'NSPrivacyAccessedAPIType'
        rows = self.manifest[key + 's']
        self.assertEqual(len(rows), 2)
        self.assertEqual({row[key]: set(row[key + 'Reasons']) for row in rows}, {
            'NSPrivacyAccessedAPICategoryUserDefaults': {'CA92.1', 'AC6B.1'},
            'NSPrivacyAccessedAPICategoryFileTimestamp': {'C617.1'},
        })


if __name__ == '__main__':
    unittest.main()
