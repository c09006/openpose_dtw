from flask import Flask, jsonify, render_template, request, Blueprint
import json
import math
import os
from werkzeug.utils import secure_filename
import cv2
import mediapipe as mp
import numpy as np
import uuid
from dtw import dtw
import time
import atexit
from apscheduler.schedulers.background import BackgroundScheduler
import threading

app = Flask(__name__, static_folder='static', static_url_path='/flask', template_folder='static')
flask_bp = Blueprint('flask', __name__, template_folder='static')

UPLOAD_FOLDER = 'uploads'
app.config['UPLOAD_FOLDER'] = UPLOAD_FOLDER

# Configuration for file cleanup
FILE_LIFETIME_SECONDS = 3600  # 1 hour
CLEANUP_INTERVAL_MINUTES = 10 # Run cleanup every 10 minutes

# In-memory stores
dtw_pose_data = {}  # Stores raw landmark data, keyed by processing_id
tasks = {}          # Stores status and results of async tasks, keyed by task_id

# --- File Cleanup Logic ---

def cleanup_old_files():
    """Removes files from the UPLOAD_FOLDER that are older than FILE_LIFETIME_SECONDS."""
    now = time.time()
    for filename in os.listdir(UPLOAD_FOLDER):
        filepath = os.path.join(UPLOAD_FOLDER, filename)
        if os.path.isfile(filepath):
            try:
                file_mod_time = os.path.getmtime(filepath)
                if (now - file_mod_time) > FILE_LIFETIME_SECONDS:
                    os.remove(filepath)
                    print(f"Removed old file: {filename}")
            except Exception as e:
                print(f"Error removing file {filepath}: {e}")

def calculate_angle(a, b, c):
    """Calculates the angle between three points (in degrees)."""
    a = np.array(a) # First
    b = np.array(b) # Mid
    c = np.array(c) # End
    
    radians = np.arctan2(c[1]-b[1], c[0]-b[0]) - np.arctan2(a[1]-b[1], a[0]-b[0])
    angle = np.abs(radians*180.0/np.pi)
    
    if angle > 180.0:
        angle = 360-angle
        
    return angle

# --- Main Application Routes ---

@flask_bp.route('/')
def index():
    return render_template('index.html')

@flask_bp.route('/api/upload', methods=['POST'])
def upload_file():
    # Synchronous upload for the main page
    if 'video' not in request.files: return jsonify({"error": "No file part"}), 400
    file = request.files['video']
    if file.filename == '': return jsonify({"error": "No selected file"}), 400

    if file:
        filename = secure_filename(file.filename)
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)

        mp_pose = mp.solutions.pose
        pose = mp_pose.Pose(static_image_mode=False, min_detection_confidence=0.5, min_tracking_confidence=0.5)
        cap = cv2.VideoCapture(filepath)
        all_frames = []
        frame_id = 0
        while cap.isOpened():
            success, image = cap.read()
            if not success: break
            image_rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
            results = pose.process(image_rgb)
            landmarks = []
            if results.pose_landmarks:
                for i, landmark in enumerate(results.pose_landmarks.landmark):
                    landmarks.append({"id": i, "x": landmark.x, "y": landmark.y, "z": landmark.z, "visibility": landmark.visibility})
            all_frames.append({"frame_id": frame_id, "landmarks": landmarks})
            frame_id += 1
        cap.release()
        pose.close()

        landmarks_only = [frame['landmarks'] for frame in all_frames]
        angles = convert_landmarks_to_angles_detailed(landmarks_only)

        return jsonify({"frames": all_frames, "angles": angles})

# --- DTW Application Routes ---

@flask_bp.route('/dtw')
def dtw_page():
    return render_template('dtw.html')

# --- Task-based Asynchronous Endpoints ---

@flask_bp.route('/api/task_status/<task_id>')
def task_status(task_id):
    """Endpoint for clients to poll for task status and results."""
    task = tasks.get(task_id)
    if not task:
        return jsonify({"status": "error", "message": "Task not found"}), 404
    return jsonify(task)

def _task_process_video(task_id, filepath):
    """Worker function to process video in the background."""
    try:
        mp_pose = mp.solutions.pose
        pose = mp_pose.Pose(static_image_mode=False, min_detection_confidence=0.5, min_tracking_confidence=0.5)
        cap = cv2.VideoCapture(filepath)
        
        all_frames_landmarks = []
        while cap.isOpened():
            success, image = cap.read()
            if not success: break
            image_rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
            results = pose.process(image_rgb)
            frame_landmarks = []
            if results.pose_landmarks:
                for i, landmark in enumerate(results.pose_landmarks.landmark):
                    frame_landmarks.append({"id": i, "x": landmark.x, "y": landmark.y, "z": landmark.z, "visibility": landmark.visibility})
            all_frames_landmarks.append(frame_landmarks)

        cap.release()
        pose.close()

        processing_id = str(uuid.uuid4())
        dtw_pose_data[processing_id] = all_frames_landmarks

        tasks[task_id] = {
            "status": "completed",
            "result": {"processing_id": processing_id}
        }
    except Exception as e:
        tasks[task_id] = {"status": "failed", "message": str(e)}

@flask_bp.route('/api/upload_for_dtw', methods=['POST'])
def upload_for_dtw():
    if 'video' not in request.files: return jsonify({"error": "No file part"}), 400
    file = request.files['video']
    if file.filename == '': return jsonify({"error": "No selected file"}), 400

    if file:
        filename = secure_filename(file.filename)
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)

        task_id = str(uuid.uuid4())
        tasks[task_id] = {"status": "processing"}
        
        thread = threading.Thread(target=_task_process_video, args=(task_id, filepath))
        thread.start()

        return jsonify({"task_id": task_id}), 202

@flask_bp.route('/api/get_pose_data/<processing_id>')
def get_pose_data(processing_id):
    # まだ解析が終わっていない場合
    if processing_id not in dtw_pose_data:
        return jsonify({
            "status": "processing"
        }), 202

    # 解析完了（空配列でも正常）
    pose_data = dtw_pose_data[processing_id]

    return jsonify({
        "status": "completed",
        "frames": pose_data
    })


@flask_bp.route('/api/get_pose_data_with_angles/<processing_id>')
def get_pose_data_with_angles(processing_id):
    if processing_id not in dtw_pose_data:
        return jsonify({
            "status": "processing"
        }), 202

    pose_data = dtw_pose_data[processing_id]
    angles = convert_landmarks_to_angles_detailed(pose_data)

    return jsonify({
        "status": "completed",
        "frames": pose_data,
        "angles": angles
    })


    angles = convert_landmarks_to_angles_detailed(pose_data)
    return jsonify({"frames": pose_data, "angles": angles})

def convert_landmarks_to_angles_detailed(landmark_frames):
    """Helper function to convert a sequence of landmark frames to a sequence of angle dictionaries."""
    angle_sequences = []
    mp_pose = mp.solutions.pose
    for frame_id, frame_landmarks in enumerate(landmark_frames):
        if not frame_landmarks:
            angle_sequences.append({"frame_id": frame_id})
            continue
        try:
            lm = frame_landmarks
            
            # Left side
            shoulder_l = [lm[mp_pose.PoseLandmark.LEFT_SHOULDER.value]['x'], lm[mp_pose.PoseLandmark.LEFT_SHOULDER.value]['y']]
            elbow_l = [lm[mp_pose.PoseLandmark.LEFT_ELBOW.value]['x'], lm[mp_pose.PoseLandmark.LEFT_ELBOW.value]['y']]
            wrist_l = [lm[mp_pose.PoseLandmark.LEFT_WRIST.value]['x'], lm[mp_pose.PoseLandmark.LEFT_WRIST.value]['y']]
            hip_l = [lm[mp_pose.PoseLandmark.LEFT_HIP.value]['x'], lm[mp_pose.PoseLandmark.LEFT_HIP.value]['y']]
            knee_l = [lm[mp_pose.PoseLandmark.LEFT_KNEE.value]['x'], lm[mp_pose.PoseLandmark.LEFT_KNEE.value]['y']]
            ankle_l = [lm[mp_pose.PoseLandmark.LEFT_ANKLE.value]['x'], lm[mp_pose.PoseLandmark.LEFT_ANKLE.value]['y']]
            
            # Right side
            shoulder_r = [lm[mp_pose.PoseLandmark.RIGHT_SHOULDER.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_SHOULDER.value]['y']]
            elbow_r = [lm[mp_pose.PoseLandmark.RIGHT_ELBOW.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_ELBOW.value]['y']]
            wrist_r = [lm[mp_pose.PoseLandmark.RIGHT_WRIST.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_WRIST.value]['y']]
            hip_r = [lm[mp_pose.PoseLandmark.RIGHT_HIP.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_HIP.value]['y']]
            knee_r = [lm[mp_pose.PoseLandmark.RIGHT_KNEE.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_KNEE.value]['y']]
            ankle_r = [lm[mp_pose.PoseLandmark.RIGHT_ANKLE.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_ANKLE.value]['y']]

            angle_sequences.append({
                "frame_id": frame_id,
                "left_elbow": calculate_angle(shoulder_l, elbow_l, wrist_l),
                "left_shoulder": calculate_angle(hip_l, shoulder_l, elbow_l),
                "left_hip": calculate_angle(shoulder_l, hip_l, knee_l),
                "left_knee": calculate_angle(hip_l, knee_l, ankle_l),
                "right_elbow": calculate_angle(shoulder_r, elbow_r, wrist_r),
                "right_shoulder": calculate_angle(hip_r, shoulder_r, elbow_r),
                "right_hip": calculate_angle(shoulder_r, hip_r, knee_r),
                "right_knee": calculate_angle(hip_r, knee_r, ankle_r)
            })
        except (IndexError, KeyError):
            angle_sequences.append({"frame_id": frame_id}) # Append with no angle data if landmarks are missing
            continue
    return angle_sequences

def convert_landmarks_to_angles(landmark_frames):
    """Helper function to convert a sequence of landmark frames to a sequence of angle vectors."""
    angle_sequences = []
    mp_pose = mp.solutions.pose
    for frame_landmarks in landmark_frames:
        if not frame_landmarks: continue
        try:
            lm = frame_landmarks
            shoulder_l = [lm[mp_pose.PoseLandmark.LEFT_SHOULDER.value]['x'], lm[mp_pose.PoseLandmark.LEFT_SHOULDER.value]['y']]
            elbow_l = [lm[mp_pose.PoseLandmark.LEFT_ELBOW.value]['x'], lm[mp_pose.PoseLandmark.LEFT_ELBOW.value]['y']]
            wrist_l = [lm[mp_pose.PoseLandmark.LEFT_WRIST.value]['x'], lm[mp_pose.PoseLandmark.LEFT_WRIST.value]['y']]
            hip_l = [lm[mp_pose.PoseLandmark.LEFT_HIP.value]['x'], lm[mp_pose.PoseLandmark.LEFT_HIP.value]['y']]
            knee_l = [lm[mp_pose.PoseLandmark.LEFT_KNEE.value]['x'], lm[mp_pose.PoseLandmark.LEFT_KNEE.value]['y']]
            ankle_l = [lm[mp_pose.PoseLandmark.LEFT_ANKLE.value]['x'], lm[mp_pose.PoseLandmark.LEFT_ANKLE.value]['y']]
            shoulder_r = [lm[mp_pose.PoseLandmark.RIGHT_SHOULDER.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_SHOULDER.value]['y']]
            elbow_r = [lm[mp_pose.PoseLandmark.RIGHT_ELBOW.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_ELBOW.value]['y']]
            wrist_r = [lm[mp_pose.PoseLandmark.RIGHT_WRIST.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_WRIST.value]['y']]
            hip_r = [lm[mp_pose.PoseLandmark.RIGHT_HIP.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_HIP.value]['y']]
            knee_r = [lm[mp_pose.PoseLandmark.RIGHT_KNEE.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_KNEE.value]['y']]
            ankle_r = [lm[mp_pose.PoseLandmark.RIGHT_ANKLE.value]['x'], lm[mp_pose.PoseLandmark.RIGHT_ANKLE.value]['y']]

            feature_vector = [
                calculate_angle(shoulder_l, elbow_l, wrist_l),
                calculate_angle(hip_l, shoulder_l, elbow_l),
                calculate_angle(shoulder_l, hip_l, knee_l),
                calculate_angle(hip_l, knee_l, ankle_l),
                calculate_angle(shoulder_r, elbow_r, wrist_r),
                calculate_angle(hip_r, shoulder_r, elbow_r),
                calculate_angle(shoulder_r, hip_r, knee_r),
                calculate_angle(hip_r, knee_r, ankle_r)
            ]
            angle_sequences.append(feature_vector)
        except (IndexError, KeyError):
            continue # Skip frames with missing landmarks for angle calculation
    return np.array(angle_sequences)

def _task_compare_dtw(task_id, data):
    """Worker function to run DTW comparison in the background."""
    try:
        video1_id = data.get('video1_id')
        video2_id = data.get('video2_id')
        trim1_start = data.get('trim1_start', 0)
        trim1_end = data.get('trim1_end', None)
        trim2_start = data.get('trim2_start', 0)
        trim2_end = data.get('trim2_end', None)

        if not video1_id or not video2_id:
            raise ValueError("Missing video IDs")

        landmark_frames1 = dtw_pose_data.get(video1_id)
        landmark_frames2 = dtw_pose_data.get(video2_id)

        if landmark_frames1 is None or landmark_frames2 is None:
            raise ValueError("Processed data not found")

        if trim1_end is None: trim1_end = len(landmark_frames1)
        trimmed_landmarks1 = landmark_frames1[trim1_start:trim1_end]

        if trim2_end is None: trim2_end = len(landmark_frames2)
        trimmed_landmarks2 = landmark_frames2[trim2_start:trim2_end]

        mirror = data.get('mirror', False)
        angle_sequence1 = convert_landmarks_to_angles(trimmed_landmarks1)
        angle_sequence2 = convert_landmarks_to_angles(trimmed_landmarks2)

        if mirror:
            swapped_angle_sequence2 = np.copy(angle_sequence2)
            swapped_angle_sequence2[:, 0:4] = angle_sequence2[:, 4:8]
            swapped_angle_sequence2[:, 4:8] = angle_sequence2[:, 0:4]
            angle_sequence2 = swapped_angle_sequence2

        if len(angle_sequence1) == 0 or len(angle_sequence2) == 0:
            raise ValueError("No detectable poses in trimmed range")

        manhattan_distance = lambda x, y: np.abs(x - y).sum()
        alignment = dtw(angle_sequence1, angle_sequence2, dist_method=manhattan_distance)
        
        k = 0.005
        similarity_percentage = 100 * np.exp(-k * alignment.normalizedDistance)

        tasks[task_id] = {"status": "completed", "result": {
            "dtw_distance": alignment.distance,
            "similarity_percentage": similarity_percentage,
            "path": {"query": alignment.index1.tolist(), "reference": alignment.index2.tolist()}
        }}
    except Exception as e:
        tasks[task_id] = {"status": "failed", "message": f"DTW calculation failed: {str(e)}"}

@flask_bp.route('/api/compare_dtw', methods=['POST'])
def compare_dtw():
    data = request.get_json()
    task_id = str(uuid.uuid4())
    tasks[task_id] = {"status": "processing"}
    
    thread = threading.Thread(target=_task_compare_dtw, args=(task_id, data))
    thread.start()
    
    return jsonify({"task_id": task_id}), 202

def _task_recommend_trim(task_id, data):
    """Worker function to recommend trim ranges in the background."""
    try:
        video1_id = data.get('video1_id')
        video2_id = data.get('video2_id')

        if not video1_id or not video2_id: raise ValueError("Missing video IDs")

        landmark_frames1 = dtw_pose_data.get(video1_id)
        landmark_frames2 = dtw_pose_data.get(video2_id)

        if landmark_frames1 is None or landmark_frames2 is None: raise ValueError("Processed data not found")

        angle_sequence1 = convert_landmarks_to_angles(landmark_frames1)
        angle_sequence2 = convert_landmarks_to_angles(landmark_frames2)

        if len(angle_sequence1) == 0 or len(angle_sequence2) == 0: raise ValueError("No detectable poses in videos")

        min_dist = float('inf')
        best_start1, best_start2, best_window_size = 0, 0, 0
        window_sizes = [30, 40, 50, 60]

        for window_size in window_sizes:
            for i in range(len(angle_sequence1) - window_size):
                for j in range(len(angle_sequence2) - window_size):
                    window1 = angle_sequence1[i:i+window_size]
                    window2 = angle_sequence2[j:j+window_size]
                    manhattan_distance = lambda x, y: np.abs(x - y).sum()
                    alignment = dtw(window1, window2, dist_method=manhattan_distance)
                    if alignment.normalizedDistance < min_dist:
                        min_dist = alignment.normalizedDistance
                        best_start1, best_start2, best_window_size = i, j, window_size
        
        tasks[task_id] = {"status": "completed", "result": {
            "video1": {"start": best_start1, "end": best_start1 + best_window_size},
            "video2": {"start": best_start2, "end": best_start2 + best_window_size}
        }}
    except Exception as e:
        tasks[task_id] = {"status": "failed", "message": str(e)}

@flask_bp.route('/api/recommend_trim', methods=['POST'])
def recommend_trim():
    data = request.get_json()
    task_id = str(uuid.uuid4())
    tasks[task_id] = {"status": "processing"}

    thread = threading.Thread(target=_task_recommend_trim, args=(task_id, data))
    thread.start()

    return jsonify({"task_id": task_id}), 202

app.register_blueprint(flask_bp, url_prefix='/flask')

if __name__ == '__main__':
    # Set up the scheduler for cleaning up old files
    scheduler = BackgroundScheduler()
    scheduler.add_job(func=cleanup_old_files, trigger="interval", minutes=CLEANUP_INTERVAL_MINUTES)
    scheduler.start()
    
    # Shut down the scheduler when exiting the app
    atexit.register(lambda: scheduler.shutdown())
    
    app.run(host='0.0.0.0', port=5000, debug=True)