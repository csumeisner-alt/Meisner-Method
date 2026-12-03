import { Router, type IRouter } from "express";
import healthRouter from "./health";
import stocksRouter from "./stocks";
import userRouter from "./user.js";
import { createOperationFastAndFuriousRouter } from "./operationFastAndFuriousRoutes.ts";

const router: IRouter = Router();

router.use(healthRouter);
router.use(stocksRouter);
router.use(createOperationFastAndFuriousRouter());
router.use(userRouter);

export default router;
