import express, { Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import dotenv from 'dotenv';
import examRoutes from './routes/examRoutes';
import { startSnapshotSyncWorker } from './workers/snapshotSyncWorker';
import { startExamReaperWorker } from './workers/examReaperWorker';

// Load environment variables before doing anything else
dotenv.config();

const app: Express = express();
const port = process.env.PORT || 3000;

// Security and utility Middlewares
app.use(helmet());
app.use(cors());
app.use(express.json());

// Routes
app.use('/api/exams', examRoutes);

// Start Server
app.listen(port, () => {
  console.log(`Server started on port ${port}`);

  // Start background workers
  startSnapshotSyncWorker();
  startExamReaperWorker(); // CRIT-3 FIX: Was declared active in agend.md §4.C but never started
});
