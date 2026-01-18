import { Request, Response } from "express";
import * as EndpointModel from "../models/endpoint.model";

export async function createEndpoint(req: Request, res: Response) {
  const { url, interval_seconds, expected_status_codes } = req.body;

  if (!url || interval_seconds < 10) {
    return res.status(400).json({ error: "Invalid input" });
  }

  const endpointId = await EndpointModel.create(req.body);
  res.status(201).json({ id: endpointId, status: "created" });
}

export async function pauseEndpoint(req: Request, res: Response) {
  await EndpointModel.pause(req.params.id);
  res.json({ id: req.params.id, paused: true });
}

export async function resumeEndpoint(req: Request, res: Response) {
  await EndpointModel.resume(req.params.id);
  res.json({ id: req.params.id, resumed: true });
}
