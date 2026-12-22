import unittest
from ci_scope import classify

class ScopeTests(unittest.TestCase):
    def test_web(self):
        self.assertEqual(classify(["web/src/main.tsx", "web/package-lock.json"]), (False, True))
    def test_android(self):
        self.assertEqual(classify(["app/src/main/java/Test.kt", "gradle/libs.versions.toml"]), (True, False))
    def test_shared(self):
        for case in ["protocol/types.ts", "supabase/functions/test.ts", "server/server.mjs",
                     "hosted-editor/src/index.ts", "config/jnotes-service.json",
                     ".github/workflows/android.yml", "web/src/reading.ts",
                     "app/src/main/java/com/plainnotes/android/data/ReadingRecord.kt", "unknown.file"]:
            self.assertEqual(classify([case]), (True, True), case)
    def test_mixed(self):
        self.assertEqual(classify(["app/src/main/a.kt", "web/src/a.ts"]), (True, True))
    def test_docs(self):
        self.assertEqual(classify(["docs/example.md", "README.md"]), (False, False))
    def test_release(self):
        self.assertEqual(classify(["releases/NOTES.md"]), (True, False))

if __name__ == "__main__":
    unittest.main()
