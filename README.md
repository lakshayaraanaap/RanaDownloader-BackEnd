# RanaDownloader Backend

Scalable backend API for RanaDownloader built with Node.js, Express.js, MongoDB, and JWT authentication.

## Tech Stack

- **Runtime:** Node.js (>=18)
- **Framework:** Express.js
- **Database:** MongoDB with Mongoose ODM
- **Authentication:** JWT (access + refresh tokens)
- **Password Hashing:** bcrypt
- **Validation:** AJV
- **Security:** Helmet, CORS, Rate Limiting
- **Logging:** Winston + Morgan
- **Compression:** express-compression

## Project Structure

```
server/
  config/           # Environment config, DB connection, constants
  controllers/      # Request handlers
  routes/           # API route definitions
  models/           # Mongoose schemas
  middleware/        # Auth, validation, error handling, rate limiting
  services/         # Business logic
  utils/            # Helpers (JWT, password, logger, response formatter)
  validators/       # AJV validation schemas
  logs/             # Application logs
  uploads/          # User uploads
  app.js            # Express app setup
  server.js         # Server entry point
```

## Prerequisites

- Node.js >= 18
- MongoDB (local or Atlas)

## Installation

```bash
cd Backend
npm install
```

## Configuration

```bash
cp .env.example .env
```

Edit `.env` with your values:

| Variable | Description | Default |
|---|---|---|
| `PORT` | Server port | `5000` |
| `MONGODB_URI` | MongoDB connection string | `mongodb://localhost:27017/ranadownloader` |
| `JWT_SECRET` | Access token secret | (must set) |
| `JWT_REFRESH_SECRET` | Refresh token secret | (must set) |
| `JWT_EXPIRES_IN` | Access token TTL | `1h` |
| `JWT_REFRESH_EXPIRES_IN` | Refresh token TTL | `7d` |
| `CORS_ORIGIN` | Allowed frontend origin | `http://localhost:3000` |
| `RATE_LIMIT_WINDOW_MS` | Rate limit window (ms) | `900000` |
| `RATE_LIMIT_MAX` | Max requests per window | `100` |

## Running

```bash
# Development (with auto-reload)
npm run dev

# Production
npm start
```

## API Endpoints

### Auth

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/register` | No | Register a new user |
| POST | `/api/auth/login` | No | Login |
| POST | `/api/auth/logout` | Yes | Logout |
| POST | `/api/auth/refresh` | No | Refresh access token |
| POST | `/api/auth/forgot-password` | No | Request password reset |
| POST | `/api/auth/reset-password` | No | Reset password with token |

### User

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/users/profile` | Yes | Get current user profile |
| PUT | `/api/users/profile` | Yes | Update profile |
| DELETE | `/api/users/profile` | Yes | Delete account |
| PUT | `/api/users/change-password` | Yes | Change password |

### Media

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/media/analyze` | Yes | Analyze a media URL |

### History

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/history` | Yes | Get download history (paginated) |
| DELETE | `/api/history/:id` | Yes | Delete history entry |

### Contact

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/contact` | No | Send a contact message |

### Analytics

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/analytics?days=7` | No | Get recent analytics |

### Health

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/health` | No | Health check |

## Supported Platforms

YouTube, Vimeo, Instagram, TikTok, Twitter/X, Facebook, Reddit

> **Note:** The media analysis endpoint provides safe metadata only (title, thumbnail, platform detection). It does not bypass platform restrictions or download copyrighted content.

## Security Features

- Helmet security headers
- CORS protection
- Rate limiting (general + auth-specific)
- JWT access/refresh token rotation
- Password hashing with bcrypt (12 rounds)
- Input validation with AJV
- Centralized error handling
- Environment variable configuration

## License

MIT
