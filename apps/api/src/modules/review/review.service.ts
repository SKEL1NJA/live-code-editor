import type { CodeReviewResult } from "@live-code-editor/shared";
import { HttpError } from "../../lib/http-error.js";
import type { SlidingWindowRateLimiter } from "../execution/rate-limiter.js";
import type { FilesService } from "../files/files.service.js";
import type { RoomsService } from "../rooms/rooms.service.js";
import { MAX_REVIEW_CODE_CHARS, type CodeReviewer } from "./gemini.reviewer.js";

export class ReviewService {
  constructor(
    private readonly roomsService: RoomsService,
    private readonly filesService: FilesService,
    private readonly reviewer: CodeReviewer,
    private readonly rateLimiter: SlidingWindowRateLimiter
  ) {}

  async reviewFile(
    roomId: string,
    fileId: string,
    userId: string
  ): Promise<CodeReviewResult> {
    await this.roomsService.requireMembership(roomId, userId, ["OWNER", "EDITOR"]);

    if (!this.rateLimiter.consume(userId)) {
      throw new HttpError(
        429,
        "RATE_LIMITED",
        "Too many code review requests, try again shortly"
      );
    }

    const file = await this.filesService.getFile(roomId, userId, fileId);

    if (file.content.trim().length === 0) {
      return {
        summary: "The file is empty, so there is nothing to review.",
        comments: [],
        model: "none",
        durationMs: 0,
      };
    }

    if (file.content.length > MAX_REVIEW_CODE_CHARS) {
      throw new HttpError(
        413,
        "CODE_TOO_LARGE",
        `File exceeds the ${MAX_REVIEW_CODE_CHARS.toLocaleString()} character limit for code review.`
      );
    }

    return this.reviewer.review({
      language: file.language,
      fileName: file.name,
      code: file.content,
    });
  }
}
