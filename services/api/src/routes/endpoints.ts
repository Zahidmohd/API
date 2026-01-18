import { Router } from "express";
import {
  createEndpoint,
  pauseEndpoint,
  resumeEndpoint
} from "../controllers/endpoints.controller";

const router = Router();

router.post("/", createEndpoint);
router.post("/:id/pause", pauseEndpoint);
router.post("/:id/resume", resumeEndpoint);

export default router;
