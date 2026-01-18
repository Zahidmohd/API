import express from "express";
import endpointsRouter from "./routes/endpoints";

const app = express();
app.use(express.json());

app.use("/api/v1/endpoints", endpointsRouter);

export default app;
