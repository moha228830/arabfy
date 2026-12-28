// The reviews module's public surface (spec 5.2, 18.15). Postgres lives in infra/ and is built in the composition root.
export { createReviewsService, linkAddress, PAGE_SIZE } from './application/service.ts';
export type { LinkAddress, ReviewPage, ReviewsDeps, ReviewsService, Submission } from './application/service.ts';
export { createReviewJob, INVITE_WINDOW_DAYS } from './application/jobs.ts';
export type { ReviewMailer, ReviewPhotos, ReviewRow, ReviewSettings, ReviewStore, ReviewsRepository } from './application/ports.ts';
export { BODY_MAX, PHOTOS_MAX, REPLY_MAX, REVIEW_LINK_DAYS, SUBMISSIONS_MAX, TITLE_MAX } from './domain/review.ts';
