const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const TEACHER_UID = "teacher_001";
const STUDENT_UID = "student_001";
const OTHER_UID = "outsider_999";
const CLASS_CODE = "CLS482";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated users cannot read or write classrooms or students", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("classrooms").doc(CLASS_CODE).get());
  await assertFails(unauthDb.collection("classrooms").where("teacherUid", "==", TEACHER_UID).get());
  await assertFails(
    unauthDb.collection("classrooms").doc(CLASS_CODE).set({
      teacherUid: TEACHER_UID,
      teacherName: "Mme Dupont",
      className: "3e B",
      codeActive: true,
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("Teacher can create classroom, toggle activation code, and query own classrooms", async () => {
  const teacherDb = testEnv.authenticatedContext(TEACHER_UID).firestore();
  const created = new Date(Date.now() - 5000);

  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).set({
      teacherUid: TEACHER_UID,
      teacherName: "M. Martin",
      className: "Terminale S2",
      codeActive: true,
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    teacherDb.collection("classrooms").where("teacherUid", "==", TEACHER_UID).get()
  );

  // Unfiltered list query on classrooms must fail
  await assertFails(teacherDb.collection("classrooms").get());

  // Teacher can toggle codeActive
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).update({
      codeActive: false,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Another user cannot toggle or hijack teacher's classroom
  const otherDb = testEnv.authenticatedContext(OTHER_UID).firestore();
  await assertFails(
    otherDb.collection("classrooms").doc(CLASS_CODE).update({
      codeActive: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("Student can enroll only when codeActive is true and teacher can view screen without student permission", async () => {
  const teacherDb = testEnv.authenticatedContext(TEACHER_UID).firestore();
  const studentDb = testEnv.authenticatedContext(STUDENT_UID).firestore();
  const outsiderDb = testEnv.authenticatedContext(OTHER_UID).firestore();
  const now = new Date(Date.now() - 10000);

  // Teacher creates inactive classroom first
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).set({
      teacherUid: TEACHER_UID,
      teacherName: "M. Martin",
      className: "4e A",
      codeActive: false,
      createdAt: now,
      updatedAt: now,
    })
  );

  const studentPayload = {
    studentUid: STUDENT_UID,
    teacherUid: TEACHER_UID,
    classCode: CLASS_CODE,
    studentName: "Lucas B.",
    deviceModel: "Pixel Tablet",
    captureReady: true,
    screenShareActive: false,
    viewRequested: false,
    mdmManaged: true,
    mdmPermissionsCount: 6,
    lastAppStatus: "En attente",
    createdAt: now,
    updatedAt: now,
  };

  // Enrollment fails while codeActive == false
  await assertFails(
    studentDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).set(studentPayload)
  );

  // Teacher activates the code
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).update({
      codeActive: true,
      updatedAt: new Date(Date.now() - 5000),
    })
  );

  // Now student enrollment succeeds
  await assertSucceeds(
    studentDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).set(studentPayload)
  );

  // Student cannot request viewRequested on their own or impersonate another student
  await assertFails(
    studentDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).update({
      viewRequested: true,
      updatedAt: new Date(Date.now() - 2000),
    })
  );

  // Teacher can list enrolled students with teacherUid filter
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).collection("students")
      .where("teacherUid", "==", TEACHER_UID)
      .get()
  );

  // Teacher initiates live screen viewing without student approval
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).update({
      viewRequested: true,
      lastAppStatus: "Partage demandé par l'enseignant",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Student writes live screen frame and teacher reads it
  await assertSucceeds(
    studentDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID)
      .collection("screen").doc("live").set({
        studentUid: STUDENT_UID,
        teacherUid: TEACHER_UID,
        frameBase64: "AQIDBA==",
        width: 540,
        height: 960,
        sequence: 1,
        active: true,
        createdAt: new Date(Date.now() - 900),
        updatedAt: new Date(Date.now() - 900),
      })
  );

  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID)
      .collection("screen").doc("live").get()
  );

  // Outsider cannot read student device or live screen frame
  await assertFails(
    outsiderDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).get()
  );
  await assertFails(
    outsiderDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID)
      .collection("screen").doc("live").get()
  );

  // Student is forbidden from deleting their own enrollment (leaving class)
  await assertFails(
    studentDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).delete()
  );

  // Teacher "Terminer la classe": deletes screen/live and resets student streaming flags without deleting student or classroom
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID)
      .collection("screen").doc("live").delete()
  );
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).update({
      viewRequested: false,
      screenShareActive: false,
      lastAppStatus: "Session terminée",
      updatedAt: new Date(Date.now() - 500),
    })
  );
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).get()
  );
  await assertSucceeds(
    teacherDb.collection("classrooms").doc(CLASS_CODE).collection("students").doc(STUDENT_UID).get()
  );
});
