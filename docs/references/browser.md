# Browser

In **Settings → Browser**, choose **Add connection**. Give it a distinct name and
describe the purpose for the proposer. New connections start paused. Switch on
**Enable browser** and save when ready.

## Search and read pages

In **Tools**, choose Ask, Allow or Off separately for **Read page**, **Search with
DuckDuckGo**, **Search with Keenable** and **Search with Brave**. Ask is the
default. Check the exact query or URL in [Approvals](approvals.md). Allow lets
any privileged agent with access send that information immediately. Queries and
URLs can contain private data and appear in local action history.

DuckDuckGo and public Keenable work without credentials. For Brave or keyed
Keenable, choose **Search key for** and enter the matching key. The host stores
it using OS encryption. Use a second connection for a second provider key.
Brave is unavailable until you save its key. A change of provider or watched
URL requires re-entering the key. Providers may rate limit or block requests.
There is no automatic fallback to another provider.

Enter comma-separated allowed or blocked page domains, such as
`example.org, example.com`. Rules include subdomains. Blocks take precedence.
An empty allow list permits any supported public site. These rules cover page reads,
watches and each redirect. Search tools use their own fixed provider endpoints.
Turn each unwanted search tool Off.

With a regular model, try “Search DuckDuckGo for the next London marathon date
and ask the reader for the date.” The PA gets a result input number and can
look it up with `search_inputs`. The [reader](approvals.md#reader-tools) handles
the content. Approval to send a query is separate from approval to release a
free-text answer. In **Inputs**, select **Tool result** or **Page change** and
choose **Inspect original input** to see the retained text.

## Watch for changes

Under **Triggers**, enter a public HTTPS URL and optionally pin the project.
**Test page** checks the page and can set the initial baseline when enabled.
**Check now** polls once. A change in extracted text starts a guarded review.
Clear the URL to stop watching while keeping the tools available. The watch is
an owner-configured input independent of the Read page output permission.
On the Browser main page, **Polling interval** defaults to 300 seconds and
**Page watch timeout** to 20 seconds across connections.

This is a text browser for HTML, plain text and JSON. It uses public IPv4
addresses, HTTPS on port 443 and domain names only. It has no signed-in session,
script execution or interactive controls. Responses over 2 MiB are rejected.
The journal keeps up to 65,536 characters per result. Retained-input reader
queries use the first 8,000. Changes beyond the saved excerpt can still trigger
a review. Avoid secret URLs since connection configuration is stored on disk.
