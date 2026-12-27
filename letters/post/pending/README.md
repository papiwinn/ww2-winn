# Bio photos awaiting William's review

Relatives submit photos from the bio pages through the Worker's `/bio-photo` route.
Images are stored in `<person-slug>/`; `submissions.jsonl` records one pending submission per line.
Nothing in this folder is automatically displayed on a bio page.

**This repository is public.** Pending photos and the details in the log are not linked from the site,
but anyone who finds the files can access them. Submitters' optional email addresses are sent only
to William through FormSubmit and are not stored here.

## Approve

1. Review the photo and find its entry by `id` or `path` in `submissions.jsonl`.
2. Move the approved image to `letters/images/bio/<person-slug>/`.
3. Add the image and an appropriate caption to `letters/post/<person-slug>.html`.
4. Remove the reviewed entry from `submissions.jsonl`, then commit and push.

## Reject

Delete the pending image and its entry from `submissions.jsonl`, then commit and push.
Deleting a file does not erase earlier versions from Git history.

When adding a new bio page, add the same mount point and shared assets used by existing bio pages,
and add its slug and name to `BIO_PEOPLE` in `workers/upload-worker.js`, then redeploy the Worker.
