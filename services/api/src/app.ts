import express from "express";
import endpointsRouter from "./routes/endpoints";

const app = express();
app.use(express.json());

app.use("/api/v1/endpoints", endpointsRouter);

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(`API Service listening on port ${PORT}`);
});

export default app;
