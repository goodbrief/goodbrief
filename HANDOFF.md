# Handoff

Branch content/gcp-landing-badge is based on 1c96a38. It adds a compact
Built for Google Cloud badge under the hero buttons and access note in
site/index.html. The landing-page self-host sentences already describe
the Google Cloud target on this base. The badge title is Built for
Google Cloud. The sub-line is: Runs on Cloud Run, Cloud SQL and
Firebase. The badge is plain text with a decorative cloud from the
existing inline SVG sprite, using the page's light and dark theme
tokens. It is not a link and does not use an official logo or wordmark.

All five visible FAQ entries match their structured questions and
answers. Headline markup and CSS are unchanged.

A local browser check of the built page confirmed the headline still
wraps as four even lines at 1440, 1280, 1024, 768 and 390 CSS pixels, with
no horizontal overflow. The working-tree privacy scan passed. landing.js
is unchanged.

The changes are committed on this branch. They have not been merged, and
the marketing site has not been uploaded from this branch.
