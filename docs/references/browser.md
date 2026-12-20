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

DuckDuckGo and public Keenable work without credentials. Public Keenable receives
the fixed app name `Proposer` in the required `X-Keenable-Title` header. For Brave or keyed
Keenable, choose **Search key for** and enter the matching key. The host stores
it using OS encryption. Use a second connection for a second provider key.
Brave is unavailable until you save its key. A change of provider or watched
URL requires re-entering the key. Providers may rate limit or block requests.
If a search fails, Proposer tries at most one other provider on the same
connection. **Allow** lets that provider receive the same query automatically.
After an approved **Ask** search, if no alternate provider is allowed, Proposer
can request separate approval for another provider set to **Ask**. Within each
mode the order is Keenable, Brave, then DuckDuckGo. Off and unavailable providers
are skipped. To keep queries with one provider, turn the others Off. A page read
never switches providers. A failed search can still have reached the provider.

Before approval, the host checks the request and whether the selected key can
be read locally and used in a request header. Only a live request can confirm
provider acceptance. Processing history and the agent’s next turn include
guidance for common failures. HTTP 202 means the request returned no usable
results, HTTP 400 suggests checking the request, and HTTP 429 means wait before
retrying. Check for an alternate provider’s result first. These messages omit
provider response bodies and keys.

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

## Take over a failed DuckDuckGo search

In **Inputs**, open the failed input. The history shows the error, for example
**Search failed — HTTP 202**. Old searches are never replayed on startup.
With the same connection still enabled, choose **Open in temporary browser** to
send the displayed query to DuckDuckGo again. Click the preview or **Take control**
to use the same window. You can scroll, edit the query and submit HTML forms.

This is a separate Chromium session on the Mac. It only opens DuckDuckGo’s HTML
search and main domain. External result links, site scripts, downloads, pop-ups
and signed-in browsing are unavailable. Some verification pages may not work.
No model sees the preview or controls the window. **Save page as input** stores
up to 65,536 characters of visible text in quarantine and closes the window.
Ask the PA to read the new input number. Closing the input history or browser
discards the session. Previews are never saved to the journal.

## Watch for changes

Under **Triggers**, enter a public HTTPS URL and optionally pin the project.
**Test page** checks the page and can set the initial baseline when enabled.
**Check now** polls once. A change in extracted text starts a guarded review.
Clear the URL to stop watching while keeping the tools available. The watch is
an owner-configured input independent of the Read page output permission.
On the Browser main page, **Polling interval** defaults to 300 seconds and
**Page watch timeout** to 20 seconds across connections.

The automated reader is a text browser for HTML, plain text and JSON. It uses public IPv4
addresses, HTTPS on port 443 and domain names only. It has no signed-in session,
script execution or interactive controls. Responses over 2 MiB are rejected.
The journal keeps up to 65,536 characters per result. Retained-input reader
queries use the first 8,000. Changes beyond the saved excerpt can still trigger
a review. Avoid secret URLs since connection configuration is stored on disk.
