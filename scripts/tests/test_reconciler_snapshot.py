import unittest
import re

from scripts.reconciler_snapshot import PROJECT_QUERY, read_snapshot


class FakeGitHub:
    def __init__(self):
        self.issues = {
            10: self.issue(10, "open", "<!-- ctr-key: CTR-A -->"),
            11: self.issue(11, "open", "<!-- ctr-key: CTR-B -->"),
        }
        self.blockers = {10: [11]}
        self.issue_reads = []
        self.graphql_reads = []

    @staticmethod
    def issue(number, state, body=""):
        return {
            "number": number, "node_id": f"I_{number}", "state": state,
            "title": f"Issue {number}", "body": body, "labels": [], "milestone": None,
            "repository": {"id": 7, "owner": {"login": "acme"}, "name": "plan"},
        }

    def rest(self, path, params):
        if path.endswith("/dependencies/blocked_by"):
            number = int(path.split("/")[-3])
            return [
                {"number": n, "repository": {"id": 7, "owner": {"login": "acme"}, "name": "plan"}}
                for n in self.blockers[number]
            ]
        number = int(path.rsplit("/", 1)[1])
        self.issue_reads.append(number)
        return self.issues[number]

    def graphql(self, query, variables):
        self.graphql_reads.append(variables.copy())
        # A complete, normalized ProjectV2-shaped response.
        return {"data": {"organization": {"projectV2": {
            "id": "PVT_1", "number": 4, "title": "Planning",
            "fields": {"pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": [
                {"id": "F_STATUS", "name": "Status", "__typename": "ProjectV2SingleSelectField",
                 "options": [{"id": "O_DONE", "name": "Done"}]}
            ]},
            "items": {"pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": [
                {"id": "IT_10", "content": {"__typename": "Issue", "id": "I_10", "number": 10, "repository": {"id": "R_7", "databaseId": 7, "nameWithOwner": "acme/plan"}},
                 "fieldValues": {"pageInfo": {"hasNextPage": False}, "nodes": []}}
            ]}
        }}}}

    def args(self):
        return dict(
            webhook={"repository": {"id": 7, "owner": {"login": "acme"}, "name": "plan"}, "issue": {"number": 10}},
            rest_reader=self.rest, graphql_reader=self.graphql,
            repository={"id": 7, "owner": "acme", "name": "plan"},
            project={"id": "PVT_1", "number": 4, "title": "Planning"},
        )


class ReconcilerSnapshotTests(unittest.TestCase):
    def test_project_repository_identity_uses_database_id(self):
        gh = FakeGitHub()
        result = read_snapshot(**gh.args())
        self.assertTrue(result["available"], result["reason"])
        self.assertIn("repository { id databaseId nameWithOwner }", PROJECT_QUERY)

    def test_project_repository_node_id_without_database_id_is_unavailable(self):
        gh = FakeGitHub()
        original = gh.graphql

        def missing_database_id(query, variables):
            result = original(query, variables)
            result["data"]["organization"]["projectV2"]["items"]["nodes"][0]["content"]["repository"] = {
                "id": "R_7", "nameWithOwner": "acme/plan"
            }
            return result

        gh.graphql = missing_database_id
        result = read_snapshot(**gh.args())
        self.assertFalse(result["available"])
        self.assertIn("different repository", result["reason"])

    def test_project_issue_without_repository_identity_is_unavailable(self):
        for missing_repository in ("omitted", None, {}):
            with self.subTest(repository=missing_repository):
                gh = FakeGitHub()
                original = gh.graphql

                def missing_repository_identity(query, variables):
                    result = original(query, variables)
                    content = result["data"]["organization"]["projectV2"]["items"]["nodes"][0]["content"]
                    if missing_repository == "omitted":
                        del content["repository"]
                    else:
                        content["repository"] = missing_repository
                    return result

                gh.graphql = missing_repository_identity
                result = read_snapshot(**gh.args())
                self.assertFalse(result["available"])
                self.assertIsNone(result["snapshot"])
                self.assertIn("repository", result["reason"])

    def test_project_pagination_requires_boolean_has_next_page_everywhere(self):
        for location in ("fields", "items", "fieldValues"):
            for invalid in ("omitted", None, "false", 0):
                with self.subTest(location=location, invalid=invalid):
                    gh = FakeGitHub()
                    original = gh.graphql

                    def malformed_pagination(query, variables):
                        result = original(query, variables)
                        board = result["data"]["organization"]["projectV2"]
                        page = board["items"] if location == "fieldValues" else board[location]
                        if location == "fieldValues":
                            page = page["nodes"][0]["fieldValues"]
                        if invalid == "omitted":
                            page.pop("pageInfo", None)
                        elif invalid is None:
                            page["pageInfo"] = None
                        else:
                            page["pageInfo"]["hasNextPage"] = invalid
                        return result

                    gh.graphql = malformed_pagination
                    result = read_snapshot(**gh.args())
                    self.assertFalse(result["available"])
                    self.assertIsNone(result["snapshot"])
                    self.assertIn("pagination", result["reason"].lower())

    def test_issue_and_project_issue_node_ids_must_be_nonempty_strings(self):
        for invalid in ("omitted", None, "", "  ", 17):
            with self.subTest(source="REST", node_id=invalid):
                gh = FakeGitHub()
                if invalid == "omitted":
                    del gh.issues[10]["node_id"]
                else:
                    gh.issues[10]["node_id"] = invalid
                result = read_snapshot(**gh.args())
                self.assertFalse(result["available"])
                self.assertIsNone(result["snapshot"])
                self.assertIn("node identity", result["reason"])

            with self.subTest(source="Project", node_id=invalid):
                gh = FakeGitHub()
                original = gh.graphql

                def malformed_content_id(query, variables):
                    result = original(query, variables)
                    content = result["data"]["organization"]["projectV2"]["items"]["nodes"][0]["content"]
                    if invalid == "omitted":
                        del content["id"]
                    else:
                        content["id"] = invalid
                    return result

                gh.graphql = malformed_content_id
                result = read_snapshot(**gh.args())
                self.assertFalse(result["available"])
                self.assertIsNone(result["snapshot"])
                self.assertIn("node identity", result["reason"])

    def test_project_field_value_query_preserves_field_names(self):
        gh = FakeGitHub()
        original = gh.graphql

        def projected(query, variables):
            result = original(query, variables)
            # Model GraphQL's inline-fragment projection for each value type.
            nodes = []
            for value_type, field_type, field_name, value_key, value in [
                ("SingleSelect", "ProjectV2SingleSelectField", "Status", "name", "Done"),
                ("Text", "ProjectV2Field", "Notes", "text", "Ready"),
            ]:
                selection = re.search(
                    rf"\.\.\. on ProjectV2ItemField{value_type}Value\s*\{{([^\n]*)",
                    query,
                )
                self.assertIsNotNone(selection)
                fragments = re.findall(r"\.\.\. on (ProjectV2\w+)\s*\{\s*name\s*\}", selection.group(1))
                self.assertIn("ProjectV2SingleSelectField", fragments)
                self.assertIn("ProjectV2IterationField", fragments)
                nodes.append({"__typename": f"ProjectV2ItemField{value_type}Value",
                              value_key: value,
                              "field": {"name": field_name} if field_type in fragments else {}})
            result["data"]["organization"]["projectV2"]["items"]["nodes"][0]["fieldValues"]["nodes"] = nodes
            return result

        gh.graphql = projected
        result = read_snapshot(**gh.args())
        self.assertTrue(result["available"], result["reason"])
        self.assertEqual(result["snapshot"]["project"]["items"][0]["fields"],
                         {"Status": "Done", "Notes": "Ready"})

    def test_live_issue_overrules_stale_webhook_and_closure_is_not_acceptance(self):
        gh = FakeGitHub()
        gh.issues[10] = gh.issue(10, "closed", "<!-- ctr-key: CTR-A -->")
        gh.issues[10]["title"] = "Current title"
        result = read_snapshot(**gh.args())
        self.assertTrue(result["available"])
        self.assertEqual(result["snapshot"]["issue"]["title"], "Current title")
        self.assertEqual(result["snapshot"]["issue"]["state"], "closed")
        self.assertEqual(result["snapshot"]["acceptance"], "unknown")
        self.assertIn(10, gh.issue_reads)

    def test_target_issue_requires_valid_state(self):
        for invalid in ("omitted", None, "merged", "", 17):
            with self.subTest(state=invalid):
                gh = FakeGitHub()
                if invalid == "omitted":
                    del gh.issues[10]["state"]
                else:
                    gh.issues[10]["state"] = invalid
                result = read_snapshot(**gh.args())
                self.assertFalse(result["available"])
                self.assertIsNone(result["snapshot"])
                self.assertIn("state", result["reason"])

    def test_blocker_requires_valid_state(self):
        for invalid in ("omitted", None, "merged", "", 17):
            with self.subTest(state=invalid):
                gh = FakeGitHub()
                if invalid == "omitted":
                    del gh.issues[11]["state"]
                else:
                    gh.issues[11]["state"] = invalid
                result = read_snapshot(**gh.args())
                self.assertFalse(result["available"])
                self.assertIsNone(result["snapshot"])
                self.assertIn("state", result["reason"])

    def test_target_and_blocker_require_nonblank_string_titles(self):
        for issue_number in (10, 11):
            for invalid in ("omitted", None, "", "  ", 17):
                with self.subTest(issue_number=issue_number, title=invalid):
                    gh = FakeGitHub()
                    if invalid == "omitted":
                        del gh.issues[issue_number]["title"]
                    else:
                        gh.issues[issue_number]["title"] = invalid
                    result = read_snapshot(**gh.args())
                    self.assertFalse(result["available"])
                    self.assertIsNone(result["snapshot"])
                    self.assertIn("title", result["reason"])

    def test_blocker_is_reread_on_each_call(self):
        gh = FakeGitHub()
        first = read_snapshot(**gh.args())
        gh.issues[11] = gh.issue(11, "closed", "<!-- ctr-key: CTR-B -->")
        second = read_snapshot(**gh.args())
        self.assertEqual(first["snapshot"]["blockers"][0]["state"], "open")
        self.assertEqual(second["snapshot"]["blockers"][0]["state"], "closed")
        self.assertGreaterEqual(gh.issue_reads.count(11), 2)

    def test_foreign_blocker_identity_is_unavailable_before_issue_read(self):
        gh = FakeGitHub()
        original = gh.rest

        def foreign_blocker(path, params):
            if path.endswith("/dependencies/blocked_by"):
                return [{"number": 11, "repository": {
                    "id": 8, "owner": {"login": "other"}, "name": "repo"
                }}]
            return original(path, params)

        result = read_snapshot(**{**gh.args(), "rest_reader": foreign_blocker})
        self.assertFalse(result["available"])
        self.assertIn("different repository", result["reason"])
        self.assertEqual(gh.issue_reads, [10])

    def test_partial_pagination_is_unavailable(self):
        gh = FakeGitHub()
        original = gh.graphql
        def partial(query, variables):
            result = original(query, variables)
            result["data"]["organization"]["projectV2"]["items"]["pageInfo"] = {
                "hasNextPage": True, "endCursor": None
            }
            return result
        gh.graphql = partial
        result = read_snapshot(**gh.args())
        self.assertFalse(result["available"])
        self.assertIn("pagination", result["reason"].lower())

    def test_foreign_webhook_identity_is_unavailable_without_reads(self):
        gh = FakeGitHub()
        args = gh.args()
        args["webhook"]["repository"]["id"] = 999
        result = read_snapshot(**args)
        self.assertFalse(result["available"])
        self.assertEqual(gh.issue_reads, [])
        self.assertEqual(gh.graphql_reads, [])

    def test_failed_authoritative_read_is_explicitly_unavailable(self):
        gh = FakeGitHub()
        def failed(*args, **kwargs):
            raise RuntimeError("transport unavailable")
        gh.graphql = failed
        result = read_snapshot(**gh.args())
        self.assertFalse(result["available"])
        self.assertIsNone(result["snapshot"])
        self.assertTrue(result["reason"])

    def test_ambiguous_ctr_key_is_rejected(self):
        gh = FakeGitHub()
        gh.issues[10]["body"] = "<!-- ctr-key: CTR-A--><!-- ctr-key: CTR-X-->"
        result = read_snapshot(**gh.args())
        self.assertFalse(result["available"])
        self.assertIn("marker", result["reason"].lower())


if __name__ == "__main__":
    unittest.main()
